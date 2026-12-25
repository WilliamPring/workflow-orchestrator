import { registerTool } from "@dsh/plugin-api";

// Helper function with retry logic
async function withRetry(fn, { maxRetries = 3, delay = 1000 } = {}) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt === maxRetries) {
        throw error;
      }
      console.log(`Attempt ${attempt} failed: ${error.message}. Retrying...`);
      await new Promise(resolve => setTimeout(resolve, delay * attempt));
    }
  }
}

// Extract findings from review text with severity levels
function extractFindings(reviewText) {
  const findings = [];
  const lines = reviewText.split('\n');
  
  let currentFinding = null;
  
  for (const line of lines) {
    // Check for severity levels
    const criticalMatch = line.match(/^(?:CRITICAL|HIGH|MEDIUM|LOW|SEVERITY:\s*)(.*)/i);
    const issueMatch = line.match(/^(?:Issue|Bug|Problem|Finding)[:\s]+(.*)/i);
    const itemMatch = line.match(/^\s*[-*]\s+(.*)/);
    
    if (criticalMatch) {
      if (currentFinding) findings.push(currentFinding);
      currentFinding = {
        severity: criticalMatch[1].trim().toUpperCase(),
        text: criticalMatch[1].trim()
      };
    } else if (issueMatch) {
      if (currentFinding) findings.push(currentFinding);
      currentFinding = {
        severity: 'MEDIUM',
        text: issueMatch[1].trim()
      };
    } else if (itemMatch && currentFinding) {
      currentFinding.text += ' ' + itemMatch[1].trim();
    }
  }
  
  if (currentFinding) findings.push(currentFinding);
  
  // Fallback: if no structured findings found, split by common patterns
  if (findings.length === 0) {
    const potentialFindings = reviewText.split(/(?:(?:CRITICAL|HIGH|Issue|Bug|Problem|Finding)[:\s-])/i);
    for (const finding of potentialFindings) {
      if (finding.trim().length > 10) {
        findings.push({
          severity: 'MEDIUM',
          text: finding.trim()
        });
      }
    }
  }
  
  return findings;
}

// Calculate severity score for fix cycle logic
function calculateSeverityScore(findings) {
  const weights = { CRITICAL: 10, HIGH: 5, MEDIUM: 2, LOW: 1 };
  return findings.reduce((score, finding) => {
    const weight = weights[finding.severity.toUpperCase()] || 1;
    return score + weight;
  }, 0);
}

registerTool("workflow-orchestrator", {
  description: "3-model development workflow: plan (Turbo Fusion), implement (Qwen3-Coder), review (Turbo Fusion), fix (Qwen3-Coder). Handles approval gates, diff review, and iterative fixes.",
  parameters: {
    type: "object",
    required: ["task"],
    properties: {
      task: {
        type: "string",
        description: "Detailed task description including features to implement, constraints, and acceptance criteria"
      },
      repo: {
        type: "string",
        description: "Repository root directory (defaults to session workspace)"
      },
      plan_model: {
        type: "string",
        default: "deepseek/deepseek-reasoner",
        description: "Model for planning phase (default: deepseek/deepseek-reasoner)"
      },
      implement_model: {
        type: "string",
        default: "qwen/qwen3-coder",
        description: "Model for implementation phase (default: qwen/qwen3-coder)"
      },
      plan_first: {
        type: "boolean",
        default: true,
        description: "Generate implementation plan before starting (requires human approval)"
      },
      review_threshold: {
        type: "integer",
        default: 10,
        description: "Minimum review findings before requesting fix cycle"
      },
      max_fix_cycles: {
        type: "integer",
        default: 3,
        description: "Maximum iterative fix cycles before reporting"
      }
    }
  }
}, async (params) => {
  const { task, repo, plan_model = "deepseek/deepseek-reasoner", implement_model = "qwen/qwen3-coder", plan_first = true, review_threshold = 10, max_fix_cycles = 3 } = params;
  const workdir = repo || ".";

  // Phase 1: Explore and Plan (using plan_model)
  let plan;
  if (plan_first) {
    try {
      // Explore codebase and generate implementation plan
      const explore_prompt = `Explore this codebase thoroughly. Read documentation, architecture files, conventions, and key source files. Understand the project structure, patterns, testing approach, and build system. Then create a detailed implementation plan for: ${task}. The plan should include: features to implement, file changes needed, dependencies between changes, testing strategy, and potential risks.`;
      const explore = await withRetry(() => subagent(explore_prompt, { workdir, model: plan_model }));
      plan = explore;
      
      // Present plan to user for approval
      const approve_prompt = `Here's the implementation plan:\n\n${plan}\n\nDo you approve this plan? Reply "approved" or provide changes.`;
      const approval_response = await withRetry(() => subagent(approve_prompt, { workdir }));
      
      // Check if plan was approved
      if (!approval_response.toLowerCase().includes("approved")) {
        return {
          status: "aborted",
          reason: "Plan not approved by user",
          approval_response: approval_response
        };
      }
    } catch (error) {
      return {
        status: "failed",
        error: "Plan phase failed after retries",
        details: error.message
      };
    }
  }

  // Phase 2: Implement (Qwen3-Coder subagent)
  try {
    const impl_prompt = `You are Qwen3-Coder implementing features for this project. Follow all existing patterns and conventions. Task: ${task}. Implementation plan:\n\n${plan || "See plan above"}.\n\nImplement all features completely. Write production-quality code with proper error handling. Add/update tests for all new code. Run the test suite and fix any failures. Build the project if applicable. Report all changes made, tests run, and any issues.`;
    const impl = await withRetry(() => subagent(impl_prompt, { workdir, model: implement_model }));
  } catch (error) {
    return {
      status: "failed",
      error: "Implementation phase failed after retries",
      details: error.message
    };
  }

  // Phase 3: Review (Turbo Fusion - root agent)
  let review;
  let findings;
  let severityScore;
  try {
    const review_prompt = `Review the git diff of changes made. Assess: correctness, adherence to project patterns, edge cases handled, test coverage, and potential bugs. Be critical and thorough. Report findings with severity levels (CRITICAL, HIGH, MEDIUM, LOW).`;
    review = await withRetry(() => subagent(review_prompt, { workdir }));
    
    // Analyze review findings
    findings = extractFindings(review);
    severityScore = calculateSeverityScore(findings);
  } catch (error) {
    return {
      status: "failed",
      error: "Review phase failed after retries",
      details: error.message
    };
  }

  let fix_cycles = 0;
  const maxSeverityScore = 50; // Maximum severity score before giving up

  // Phase 4: Fix cycles (Qwen3-Coder) - severity-based, not count-based
  while (severityScore > review_threshold && fix_cycles < max_fix_cycles) {
    fix_cycles++;
    const fix_prompt = `Fix the following code review issues. Focus on CRITICAL and HIGH severity items first:\n\n${findings.map(f => `[${f.severity}] ${f.text}`).join("\n")}\n\nRun all tests after fixing. Report changes made and test results.`;
    
    try {
      const fix = await withRetry(() => subagent(fix_prompt, { workdir, model: implement_model }));
      
      // Re-review
      const re_review = await withRetry(() => subagent("Re-review the git diff after fixes. Report remaining findings with severity levels.", { workdir }));
      const new_findings = extractFindings(re_review);
      const newSeverityScore = calculateSeverityScore(new_findings);
      
      if (newSeverityScore >= severityScore) {
        break; // No improvement, stop iterating
      }
      
      findings = new_findings;
      severityScore = newSeverityScore;
    } catch (error) {
      return {
        status: "failed",
        error: `Fix cycle ${fix_cycles} failed`,
        details: error.message
      };
    }
  }

  // Final verification
  let verify;
  try {
    const verify_prompt = `Run the full test suite and build. Report pass/fail status, test coverage, and any remaining issues.`;
    verify = await withRetry(() => subagent(verify_prompt, { workdir }));
  } catch (error) {
    return {
      status: "failed",
      error: "Verification phase failed after retries",
      details: error.message
    };
  }

  return {
    plan: plan,
    implementation: impl,
    review: review,
    findings: findings.length,
    severityScore: severityScore,
    fix_cycles: fix_cycles,
    verification: verify,
    status: "completed"
  };
});