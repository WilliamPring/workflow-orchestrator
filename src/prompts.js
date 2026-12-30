// Every prompt the workflow sends, in one place so they are easy to tune.
//
// Two rules run through all of them, both about context:
//  1. Hand subagents FILE PATHS, not pasted content. They read only what they need.
//  2. Detailed output goes to a FILE; the reply is a short summary. The reply is
//     what lands back in the orchestrator's context, so it must stay small.

const CONTEXT_RULES = `
Context budget rules (you have a limited context window; running out loses your work):
- Search before you read: use grep/glob/file listings to find the few files that matter, then read those. Do not read whole directories, lockfiles, build output, vendored or generated code.
- Read large files in parts (the relevant function or section), not end to end.
- Do not paste file contents or long command output into your reply.
- If the work is clearly bigger than you can finish, finish a coherent part, write what is left to the notes file you were given, and say so in your reply.`.trim();

const SHORT_REPLY = (words) => `Your final reply must be at most ${words} words. Put detail in the files named above, not in the reply.`;

export function planPrompt({ paths, feedback, correction, previousPlanExists }) {
  return `You are planning a code change. Do not change any source files.

Task: read ${paths.task}
${feedback ? `\nThe user reviewed the previous plan (${paths.plan}) and asked for changes:\n${feedback}\nRevise the plan accordingly.\n` : ""}${correction ? `\nYour previous output was rejected: ${correction}\n` : ""}${!feedback && previousPlanExists ? `\nA previous plan exists at ${paths.plan}; replace it.\n` : ""}
Explore only as much of the codebase as the task needs: start with the README / docs and the directories the task touches, find the conventions, the test command and the build command. Stop exploring once you can plan.

Write two files:
1. ${paths.plan}: the plan in Markdown: approach, files to change, test strategy, risks, and the test and build commands you found.
2. ${paths.tasks}: JSON array of small, ordered implementation tasks, each one doable by a fresh engineer with no other context:
   [{"id": "T1", "title": "...", "files": ["src/..."], "details": "what to do", "done_when": "how to tell it is finished"}]
   Prefer 2-8 tasks. Each task should touch a handful of files.

${CONTEXT_RULES}

${SHORT_REPLY(150)}`;
}

export function implementPrompt({ paths, task, attempt }) {
  return `You are implementing ONE task of a larger plan. Other tasks are done by other engineers.

Overall goal: ${paths.task}
Plan: ${paths.plan} (read the sections relevant to your task)
Task list: ${paths.tasks}
Your task: ${task.id} "${task.title}". Do only this task.${task.files?.length ? ` Files it touches: ${task.files.join(", ")}.` : ""}
Notes from earlier tasks (read if relevant): ${paths.notes}/
${attempt > 1 ? `\nThis is retry ${attempt}: an earlier attempt failed part way. Check \`git status\` and \`git diff\` first and continue from what is already there rather than starting over.\n` : ""}
Follow the project's existing patterns. Add or update tests for what you change and run the relevant tests. Do not commit.

When done, write ${paths.notes}/${task.id}.md: files changed, tests run and their result, anything later tasks or the reviewer must know.

${CONTEXT_RULES}

${SHORT_REPLY(120)}`;
}

export function reviewPrompt({ paths, baseCommit, files, outFile, batch }) {
  return `You are reviewing a code change. Do not change any source files.

Goal of the change: ${paths.task}
Plan: ${paths.plan}
Review only these files${batch ? ` (batch ${batch.index} of ${batch.total}; other files are reviewed separately)` : ""}:
${files.map((f) => `- ${f}`).join("\n")}

See the change with \`git diff ${baseCommit} -- <file>\` (new untracked files: read them directly).
Look for: incorrect behaviour, missed requirements, edge cases, missing or weak tests, security problems, and departures from the project's patterns. Report real problems, not style preferences.

Write ${outFile} as JSON, and nothing else in it:
{"findings": [{"severity": "CRITICAL|HIGH|MEDIUM|LOW", "file": "path", "line": 12, "summary": "what is wrong and why it matters"}]}
CRITICAL = broken behaviour, data loss or security hole. HIGH = a bug a user will hit or a missed requirement. MEDIUM = edge case or missing test. LOW = minor.
If nothing is wrong write {"findings": []}.

${CONTEXT_RULES}

${SHORT_REPLY(80)}`;
}

export function fixPrompt({ paths, findingsFile, ids }) {
  return `You are fixing review findings on a code change.

Goal of the change: ${paths.task}
Findings: ${findingsFile}. Fix only these ids: ${ids.join(", ")}.
Most severe first. If you believe a finding is wrong, do not change the code for it; say why in the notes.
Run the relevant tests after fixing. Do not commit.

Append to ${paths.notes}/fixes.md: per finding id, fixed / not fixed and why.

${CONTEXT_RULES}

${SHORT_REPLY(100)}`;
}

export function verifyPrompt({ paths }) {
  return `You are doing the final verification of a code change. Do not change any source files.

The plan at ${paths.plan} names the test and build commands; if it does not, find them (package.json scripts, Makefile, CI config).
Run the full test suite, then the build (and the linter / type checker if the project has one).

Write ${paths.verify} as JSON:
{"tests": "pass|fail|none", "build": "pass|fail|none", "lint": "pass|fail|none", "commands": ["..."], "failures": ["short description of each failure"]}

Do not paste command output into the reply or the file: keep only the failing test names and the first line of each error.

${SHORT_REPLY(80)}`;
}
