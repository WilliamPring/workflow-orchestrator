# Prompts for building the token-optimized workflow with a local model

Use these with your local model in DSH, one step at a time. They are in evidence order: each step saves the most tokens for the least risk, based on `bench/token-model.mjs` and the plan in `dev-workflow-arch.md`.

## How to use

1. **One step per fresh DSH conversation.** Never paste two steps into one. A fresh conversation starts with an empty context, which is the whole point.
2. **Copy only the fenced prompt block.** The text around it is for you.
3. **After each step, check the work yourself:**
   - Run `node --test test/*.test.js`.
   - Read `git diff`.
   - Check that the version in `package.json` and the top of `CHANGELOG.md` were bumped (each prompt names the exact version).
   - Commit if you are happy (`git commit -am "step N: ..."`).
   - The model is told not to commit, so a bad step costs one `git checkout .`.
4. **If the model runs out of context or loops,** stop it, run `git checkout .`, and split the step. Each step lists a natural split point.
5. **Versions:** step 1 changes the tool's parameters, so it is a major bump (2.0.0). Every later step adds a feature, so it is a minor bump (2.1.0, 2.2.0 and so on). Docs-only or fix-only changes are patch bumps. If you skip or reorder steps, keep this rule and change the version named in the prompt.
6. **Stop at the checkpoint after step 2** and measure before building more. The savings from steps 3–6 depend on numbers only a real run gives you.

Every prompt starts with the same rules block. It is repeated on purpose: each conversation starts empty.

---

## Step 1: Wire in the engine (prerequisite)

Why: the committed tool (`src/tools/workflow-orchestrator.js`) pastes the whole plan into prompts, returns everything into your chat, and does not run. The engine (`src/workflow.js`, committed and tested) already keeps state on disk and keeps replies short. Nothing else works until it is connected.

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Make the DSH tool use the engine in src/workflow.js instead of the old code in src/tools/workflow-orchestrator.js.

READ: src/workflow.js (lines 1-60: the host contract and DEFAULTS), src/tools/workflow-orchestrator.js, src/index.js, cordis.patch.yml, package.json.

DO:
1. Find out how a DSH plugin tool starts a subagent. The old code calls a bare `subagent(prompt, { workdir, model })` that is never imported. Check @dsh/plugin-api (its types, README or exports in node_modules) and the tool handler's arguments. Do not guess. If you cannot find it, stop and report exactly what you found.
2. Create src/host.js exporting createHost(subagentFn, cwd). It returns { subagent, progress, cwd } as described at the top of src/workflow.js. It must not import @dsh/plugin-api, so tests can use it.
3. Rewrite src/tools/workflow-orchestrator.js as a thin adapter: registerTool(...) whose handler calls runWorkflow(params, createHost(<real subagent>, <workspace dir>)) and returns the result. Delete the old helper functions in that file.
4. Make the tool parameters match the engine: task, run_id, feedback, repo, plan_model, implement_model, auto_approve, fix_until, max_fix_cycles, review_batch_size, fix_batch_size. Nothing is required (task or run_id is checked in code). Keep every description under 12 words: the schema is sent on every turn. Use the same parameters in cordis.patch.yml and keep its handler line.
5. package.json: add "type": "module" and "scripts": { "test": "node --test test/*.test.js" }. Keep the existing "dsh" block.
6. Add test/host.test.js: createHost with a fake subagent function passes prompt, workdir and model through.

VERSION: set "version" in package.json to "2.0.0". Add a "## 2.0.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes, src/tools/workflow-orchestrator.js has no prompt text of its own, and cordis.patch.yml matches the registerTool schema.
SPLIT POINT if too big: do items 1-3 first, then 4-6 in a new conversation.
```

---

## Step 2: Record token usage (measurement)

Why: every saving figure so far is modeled, and the result ranges from 20% to 65% depending on unmeasured numbers. This step makes the engine write down real numbers.

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Record token usage for every subagent call in a workflow run.

READ: src/workflow.js (the `call` helper inside runWorkflow, and result()), src/host.js, src/run-state.js (createRun, runPaths), test/workflow.test.js (only the fakeHost function).

DO:
1. host.subagent may return a string, or an object { text, usage, timings, turns }. Find out which in DSH (check the same place step 1 found the subagent function). In the engine, accept both: use `text` (or the string) as the reply.
2. After every call, append one JSON line to <run dir>/usage.jsonl: { at, phase, label, model, ms, prompt_tokens, cached_tokens, completion_tokens, turns }. Use null for anything not available. ms is always measured by the engine.
   - usage.prompt_tokens includes cached tokens. If available, cached_tokens comes from usage.prompt_tokens_details.cached_tokens.
3. Add to the result summary (it must stay small): usage: { calls, ms, prompt_tokens, cached_tokens, completion_tokens } summed over the run, plus the same sums per phase (plan, implement, review, fix, verify).
4. Tests: the fake host returns { text: "ok", usage: { prompt_tokens: 100, completion_tokens: 10 } } for one call kind and a plain string for the others. Check that usage.jsonl has one line per call and that the summary sums are correct.

VERSION: set "version" in package.json to "2.1.0". Add a "## 2.1.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes and a run writes usage.jsonl with one line per subagent call.
```

### Checkpoint: measure before going on

Run one real, medium-size task, with 3–5 tasks and clear acceptance criteria, all the way to done. Then note:
- the `usage` totals per phase from the result;
- `wc -l` of `usage.jsonl` (the number of calls);
- the wall time.

If DSH gave no token numbers (all null), run llama-server with `--metrics` and read `curl -s "127.0.0.1:8080/metrics?model=<name>"` before and after one phase that uses a single model.

What the numbers tell you:
- **Verify is a large share:** step 3 is worth it.
- **Plan or implement dominate:** step 5 matters most.
- **Thinking-heavy phases are slow:** do the server tuning section first. It needs no code.

---

## Step 3: Verify in code, not with a model

Why: the verify phase runs a whole agent just to run `npm test`, about 20k tokens in the model. Code does it for 0 tokens. A model is only needed when something fails, and even then a short failure tail is enough.

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Run the test, build and lint commands directly from code in the verify phase.

READ: src/prompts.js (planPrompt, verifyPrompt), src/workflow.js (the "4. verify" block and parseVerify), src/run-state.js (runPaths).

DO:
1. planPrompt: also ask the planner to write <run dir>/commands.json as {"test": "...", "build": "...", "lint": "..."}, with null for any that do not exist. Add `commands` to runPaths.
2. New src/runner.js: runCommands(repo, commands, { timeoutMs = 600000 }) runs each non-null command with `sh -c` in the repo. It returns { tests, build, lint, failures }, where each value is pass | fail | none, and failures holds the command plus the last 30 lines of its output for each failed command only.
3. Verify phase: if commands.json exists and parses, use runCommands and make NO model call. Otherwise fall back to the existing model-based verify.
4. Tests: a passing command (`node -e "process.exit(0)"`) gives pass with no subagent call. A failing one gives fail with a short failure tail. A missing commands.json falls back to the subagent.

VERSION: set "version" in package.json to "2.2.0". Add a "## 2.2.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes, and a run with commands.json makes no verify subagent call.
```

---

## Step 4: Smaller outputs from every subagent

Why: tool output is about 70% of prompt tokens. Generated tokens are the slowest ones locally, and thinking is about half of them.

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Cut tool output and generated tokens per subagent.

READ: src/prompts.js (CONTEXT_RULES, implementPrompt, fixPrompt), src/workflow.js (DEFAULTS and the `call` helper), src/host.js.

DO:
1. Add these lines to CONTEXT_RULES, keeping the whole block short:
   - "Run only the tests for the files you changed, with the quietest reporter. Pipe long output through `tail -n 40`."
   - "Never cat whole files over 200 lines. Use grep -n, then read the lines you need."
2. Add DEFAULTS.max_tokens = { plan: 4000, implement: 8000, review: 3000, fix: 6000, verify: 1500 } and DEFAULTS.thinking = { plan: true, implement: false, review: true, fix: false, verify: false }. Pass { max_tokens, thinking } for the current phase in the subagent options.
3. host.js passes max_tokens and thinking on to DSH only if DSH's subagent supports them (check what step 1 found). If it does not, ignore them, and add a one-line comment saying they are unsupported.
4. Tests: the options reaching the fake host carry the right max_tokens and thinking per phase.

VERSION: set "version" in package.json to "2.3.0". Add a "## 2.3.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes.
```

---

## Step 5: Give subagents what they need, so they don't go exploring

Why: exploration turns (searching and reading files) are the largest modeled saving. A repo map built in code replaces most of the planner's exploration, and a context pack replaces most of the implementer's. This step depends on the planner listing the right files. Check `tasks.json` from your checkpoint run: if its `files` lists were wrong, fix the planner prompt first.

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Build a repo map in code for the planner, and context packs for implement and fix.

READ: src/prompts.js, src/workflow.js (plan, implement and fix blocks), src/run-state.js, src/findings.js (finding shape).

DO:
1. New src/context.js:
   - repoMap(repo): uses `git ls-files` and skips lockfiles, minified, generated, vendored and binary files. For each file it lists the path, line count and, for .js/.ts/.py, the top-level exported names (regex is fine). Cap the output at 8000 characters, then write it to .workflow/repo-map.md together with HEAD's sha. Rebuild only when HEAD changes.
   - taskPack(repo, files, maxChars = 12000): the contents of the task's listed files if they fit in maxChars together, otherwise just the paths with line counts.
   - findingPack(repo, findings): for each finding with file and line, lines line-25 to line+25 of that file.
2. planPrompt: "Start from .workflow/repo-map.md. Open files only to confirm details." Also ask the planner to write .workflow/repo-profile.md (conventions, test/build commands, where things live) if it is missing. On later runs, tell it to read that file instead of rediscovering.
3. readTasks: keep each task's `files` array. implementPrompt includes taskPack output under "Files for this task:". fixPrompt includes findingPack output for its finding ids.
4. Tests: repoMap respects the cap and skips package-lock.json. taskPack falls back to paths when too big. The implement prompt contains the pack.

VERSION: set "version" in package.json to "2.4.0". Add a "## 2.4.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes.
SPLIT POINT: item 1 + its tests first, items 2-3 in a new conversation.
```

---

## Step 6: Fewer model switches and smaller re-reviews

Why: with `--models-max 1`, every switch reloads the model and loses the prompt cache. Re-reviews currently re-read every changed file.

Risks to keep in mind:
- Reviewing on the implement model means it is blind to its own mistakes, so it is opt-in.
- Re-reviewing only the files a fix touched relies on step 3's tests to catch regressions elsewhere.

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Add a review_model option and scope re-reviews to the files a fix touched.

READ: src/workflow.js (models, the review/fix loop, reviewChanges), src/prompts.js (reviewPrompt).

DO:
1. DEFAULTS.review_model = null, meaning use plan_model. Review uses models.review. Verify (when it still needs a model) uses the same model as review. Save it in state.models like the others.
2. Before each fix cycle, record HEAD plus `git diff --name-only` (and untracked files). After the fixes, the next review covers only files changed by the fix. The reviewer prompt lists the finding ids from the previous cycle to confirm are fixed.
3. DEFAULTS.rereview_scope = "touched" ("all" keeps the current behaviour).
4. Tests: a fix that touches 1 of 10 files leads to a re-review of 1 file. With review_model set, review calls use that model.

VERSION: set "version" in package.json to "2.5.0". Add a "## 2.5.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes.
```

---

## Steps 7–9: The flow features (features, checkpoints, handoff)

These add what you wanted for the flow: features with dependencies, git checkpoints, and resuming from a new conversation. They save few tokens themselves, but they are built so they don't add any.

### Step 7: Features with dependencies

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Group tasks into features with dependencies, without adding model calls.

READ: src/run-state.js (createRun, readTasks, loadRun), src/workflow.js (implement and review blocks), src/prompts.js (planPrompt).

DO:
1. planPrompt: tasks.json becomes {"features": [{"id": "F1", "title": "...", "depends_on": [], "tasks": [<same task shape as now>]}]}. Still accept the old flat array as one feature F1.
2. New src/features.js (pure functions, no I/O): readyFeatures(state), setStatus(feature, status), and a dependency-cycle check that throws a clear error.
3. Execution order, grouped by model to avoid reloads: implement every task of all ready features, then review each finished feature, then fix. Repeat until all features are done or blocked.
4. Migrate old state.json files (tasks but no features) on load into one feature.
5. Tests: dependency order is respected, a cycle is reported, and an old flat tasks.json still works.

VERSION: set "version" in package.json to "2.6.0". Add a "## 2.6.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes and the plan phase still makes exactly one planner call.
```

### Step 8: Git checkpoints

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Commit each finished feature on a work branch, never losing uncommitted changes.

READ: src/workflow.js (run start, the dirty-tree check, reviewChanges), src/run-state.js.

DO:
1. New src/checkpoint.js: startBranch (create workflow/<run id> from base_commit), checkpoint(message) (`git add -A -- . ':!.workflow'` then commit, returning the sha), and saveWip() (the same with a "WIP" message, used on resume when the tree is dirty).
2. DEFAULTS.checkpoint_mode = "per_feature" (also "off" and "per_task"). Save each feature's checkpoint sha in state.
3. Review a feature with `git diff <previous checkpoint>..HEAD`, not from base_commit.
4. On resume, if the tree is dirty, call saveWip() first. Never run git reset, git checkout -- or git clean.
5. Tests: a checkpoint excludes .workflow/, a dirty resume creates a WIP commit and loses nothing, and mode "off" makes no commits.

VERSION: set "version" in package.json to "2.7.0". Add a "## 2.7.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes.
```

### Step 9: Handoff and status, written by code

```text
RULES: Search before reading. Read only the files named below unless you must. Read big files in parts. Never paste file contents or long command output into your reply. Do not commit. Final reply: max 100 words.

TASK: Resume from a new DSH conversation with no model calls.

READ: src/workflow.js (result, writeReport), src/run-state.js.

DO:
1. New src/handoff.js: renderHandoff(state) returns Markdown of at most 40 lines: the goal (first line of task.md), the feature table with statuses, the current phase, the last error, and the exact tool call to resume. Write it to <run dir>/handoff.md after every saveState.
2. Add a tool parameter action: "status". With run_id it returns the handoff text. Without one it lists runs (id, phase, updated_at). It never calls a subagent.
3. Tests: status makes zero subagent calls, and the handoff stays at 40 lines or fewer with 20 features.

VERSION: set "version" in package.json to "2.8.0". Add a "## 2.8.0" section at the top of CHANGELOG.md: today's date, then at most 5 bullets on what changed for someone using the tool.
DONE WHEN: the version and CHANGELOG entry are done, `npm test` passes.
```

---

## Server tuning (no code, do any time)

Check each flag against `llama-server --help` for your build; flags change between versions.

- **Thinking is about half of all generated tokens.** Cap it where your build supports it:
  - `--reasoning-budget N` (recent builds accept a real cap for N > 0), or turn thinking off for the coder model in `models.ini`;
  - or send `"chat_template_kwargs": {"enable_thinking": false}` per request for Qwen3-style templates. This is believed to work but unverified.
- **Keep the prompt prefix stable.** If DSH puts the time or git status in the system prompt, every turn re-processes everything. Check the server log for prompt-cache reuse between turns of one subagent.
- **Keep the cache across model switches:**
  - `--cache-ram` keeps a RAM prompt cache, on by default in recent builds.
  - `--cache-disk` can keep it across model unloads (experimental).
- **Context size:** the current planner can reach about 37k tokens of context. Make sure `-c` for the plan model is at least 40k, or the harness will compact, which costs more than it saves.
- **Speculative decoding** (`--spec-type`, n-gram drafting) speeds up edit-heavy turns without extra VRAM. It saves time, not tokens.
