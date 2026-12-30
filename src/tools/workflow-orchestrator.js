// Host adapter for the workflow-orchestrator DSH tool.
//
// The engine (src/workflow.js) is deliberately DSH-agnostic: it drives
// plan -> implement -> review -> fix -> verify through a single
// host.subagent(prompt, { workdir, model }) hook. This file is the only DSH
// coupling: it turns that hook into blocking child runs on the "spawn"
// subagent provider (caller delivery), registers the tool with the tools
// service, and renders engine results for the calling agent.

import { defineTool } from "@deepseek-ai/dsh-tools";

import { runWorkflow } from "../workflow.js";

const TOOL_NAME = "workflow-orchestrator";

/** Engine parameters, passed through from the tool arguments verbatim. */
const ENGINE_PARAMS = [
  "task",
  "run_id",
  "feedback",
  "repo",
  "auto_approve",
  "plan_model",
  "implement_model",
  "fix_until",
  "max_fix_cycles",
  "review_batch_size",
  "fix_batch_size",
];

/** Join the text blocks of a finished child run into one string. */
function outputToText(output) {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return "";
  return output
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

/** Split a "provider/model" route; null when it is not a usable route. */
function splitModelRoute(model) {
  const s = String(model ?? "").trim();
  const i = s.indexOf("/");
  if (i <= 0 || i === s.length - 1) return null;
  return { provider: s.slice(0, i), model: s.slice(i + 1) };
}

/** Short summary of an engine result for the calling agent; details stay on disk. */
function renderResult(value) {
  const head = value.run_id ? `Workflow run ${value.run_id}: ${value.status}.` : `Workflow: ${value.status}.`;
  const lines = [head];
  if (value.reason) lines.push(`Reason: ${value.reason}`);
  if (value.error) lines.push(`Error${value.phase ? ` (phase: ${value.phase})` : ""}: ${value.error}`);
  if (value.status === "awaiting_approval") {
    if (value.plan_file) lines.push(`Plan: ${value.plan_file}`);
    if (value.todo_file) lines.push(`Checklist: ${value.todo_file}`);
    if (Array.isArray(value.tasks) && value.tasks.length > 0) {
      lines.push(`Tasks:\n${value.tasks.map((t) => `- ${t}`).join("\n")}`);
    }
  }
  const s = value.summary;
  if (s && typeof s === "object") {
    lines.push(`Tasks done: ${s.tasks_done ?? "?"}`);
    if (s.findings && typeof s.findings === "object") {
      const parts = Object.entries(s.findings).map(([k, v]) => `${k} ${v}`);
      lines.push(`Findings: ${parts.length > 0 ? parts.join(", ") : "none"}`);
    }
    lines.push(`Fix cycles: ${s.fix_cycles ?? 0}`);
    if (s.verify && typeof s.verify === "object") {
      lines.push(`Verification: tests=${s.verify.tests ?? "?"} build=${s.verify.build ?? "?"} lint=${s.verify.lint ?? "?"}`);
    }
    if (Array.isArray(s.warnings) && s.warnings.length > 0) lines.push(`Warnings: ${s.warnings.join("; ")}`);
    if (value.report_file) lines.push(`Report: ${value.report_file}`);
  }
  if (value.next_step) lines.push(value.next_step);
  return lines.join("\n");
}

/** The session workspace, when the workingDirectory service can vouch for it. */
async function resolveWorkspace(ctx, parent, signal) {
  try {
    const workingDirectory = ctx.get("workingDirectory");
    if (typeof workingDirectory?.ensure === "function") return await workingDirectory.ensure(parent, signal);
  } catch {
    /* unavailable: let the engine fall back to process.cwd() */
  }
  return process.cwd();
}

/** One blocking child run: start on the configured provider, wait, hand back its text. */
async function runChild(ctx, config, parent, signal, prompt, { workdir, model, label } = {}) {
  const spec = {
    provider: config.provider || "spawn",
    label: label ? `workflow ${label}` : "workflow child",
    prompt: [{ type: "text", text: prompt }],
    parent,
    signal,
    delivery: "caller",
  };
  if (workdir) spec.cwd = workdir;
  const route = splitModelRoute(model);
  if (route) spec.agentOptions = { provider: route.provider, model: route.model };

  let run;
  try {
    run = await ctx.subagents.startActivation(spec);
  } catch (error) {
    if (!spec.agentOptions) throw error;
    // The requested route is not allowed here; retry once inheriting the parent's live route.
    ctx.logger?.warn?.(
      `workflow-orchestrator: model route "${model}" unavailable (${error.message}); inheriting the parent route`,
    );
    delete spec.agentOptions;
    run = await ctx.subagents.startActivation(spec);
  }

  try {
    const result = await run.result;
    const stopReason = result?.stopReason;
    if (stopReason !== "completed") {
      const raw = result?.error ?? stopReason;
      const detail = typeof raw === "string" ? raw : (raw?.message ?? JSON.stringify(raw));
      throw new Error(`workflow subagent stopped (${stopReason}): ${detail}`);
    }
    return outputToText(result?.output);
  } finally {
    try {
      await run.dispose();
    } catch {
      /* already disposed */
    }
  }
}

/**
 * Build the workflow-orchestrator tool definition.
 * @param ctx cordis context (tools, subagents, workingDirectory services).
 * @param config validated plugin config (see src/index.js Config).
 */
export function defineWorkflowTool(ctx, config) {
  const defaults = {};
  if (config.plan_model !== undefined) defaults.plan_model = config.plan_model;
  if (config.implement_model !== undefined) defaults.implement_model = config.implement_model;
  if (config.auto_approve !== undefined) defaults.auto_approve = config.auto_approve;

  return defineTool({
    name: TOOL_NAME,
    host: "independent",
    description:
      "Run a development workflow: plan, implement, review, fix and verify, each phase executed by a subagent on a selectable model. " +
      "Both model slots default to the profile routes; pass plan_model or implement_model as provider/model to switch per call. " +
      "A new run needs a task plus a clean git tree with at least one commit; it pauses at awaiting_approval with a plan for review. " +
      "Call again with the run_id (and optional feedback) to approve, revise, or resume a failed run. " +
      "The call blocks until the workflow pauses or finishes; full artifacts live under .workflow/runs/<run_id>/.",
    parameters: {
      task: {
        type: "string",
        description:
          "Detailed task description: features to implement, constraints, acceptance criteria. Required for a new run; omit when resuming with run_id.",
      },
      run_id: {
        type: "string",
        description:
          "Existing run id to resume (from a previous awaiting_approval or failed result). Resumes from the recorded phase; completed tasks are not redone.",
      },
      feedback: {
        type: "string",
        description:
          "Changes to apply to the plan when resuming an awaiting_approval run; omit to approve the plan as-is and continue to implementation.",
      },
      repo: {
        type: "string",
        description: "Repository root (defaults to the session workspace). Must be a git repository.",
      },
      auto_approve: {
        type: "boolean",
        description: "Skip the plan approval gate and go straight to implementation. Defaults to the profile setting.",
      },
      plan_model: {
        type: "string",
        description: "Model route provider/model for planning, review and verification (default: the profile/DEFAULTS route).",
      },
      implement_model: {
        type: "string",
        description: "Model route provider/model for implementation and fix cycles (default: the profile/DEFAULTS route).",
      },
      fix_until: {
        type: "string",
        enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW"],
        description: "Severity floor the fix cycles must clear before verification (default: HIGH).",
      },
      max_fix_cycles: {
        type: "integer",
        description: "Maximum fix cycles before reporting remaining findings (default: 3).",
      },
      review_batch_size: {
        type: "integer",
        description: "Changed files per review subagent batch (default: 12).",
      },
      fix_batch_size: {
        type: "integer",
        description: "Findings per fix subagent batch (default: 8).",
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: true,
        properties: {
          status: {
            type: "string",
            required: true,
            enum: ["blocked", "awaiting_approval", "failed", "done", "done_with_issues"],
          },
          run_id: { type: "string" },
          run_dir: { type: "string" },
          phase: { type: "string" },
          reason: { type: "string" },
          error: { type: "string" },
          plan_file: { type: "string" },
          todo_file: { type: "string" },
          report_file: { type: "string" },
          tasks: { type: "array", items: { type: "string" } },
          summary: { type: "object", additionalProperties: true },
          next_step: { type: "string" },
        },
      },
      render(args, value) {
        return [{ type: "text", text: renderResult(value) }];
      },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const parent = exec.agent;
      if (!parent) throw new Error("workflow-orchestrator: no calling agent available (exec.agent is undefined)");

      // Mirror the caller turn's cancellation into the child runs.
      const controller = new AbortController();
      const forwardAbort = () => controller.abort();
      if (exec.signal) {
        if (exec.signal.aborted) controller.abort();
        else exec.signal.addEventListener("abort", forwardAbort, { once: true });
      }

      const params = Object.fromEntries(
        ENGINE_PARAMS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]),
      );

      try {
        const host = {
          cwd: await resolveWorkspace(ctx, parent, controller.signal),
          defaults,
          retryDelayMs: config.retry_delay_ms ?? 1000,
          progress: (msg) => {
            if (typeof ctx.logger?.info === "function") ctx.logger.info(msg);
            else console.log(msg);
          },
          async subagent(prompt, options) {
            return runChild(ctx, config, parent, controller.signal, prompt, options);
          },
        };
        return await runWorkflow(params, host);
      } finally {
        exec.signal?.removeEventListener("abort", forwardAbort);
      }
    },
  });
}
