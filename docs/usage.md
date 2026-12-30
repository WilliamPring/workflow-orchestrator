# Using the workflow tool

This is the reference for calling the workflow: what to pass, what you get back, where the files go, and how to recover. It describes the engine in `src/workflow.js` as it is today.

> **Not yet wired into DSH.** The DSH tool still runs the old code until step 1 of [local-model-prompts.md](local-model-prompts.md) is done. Planned additions are listed at the end, marked as planned.

## The flow

```
start (task) ──► plan ──► awaiting_approval ──► implement ──► review ⇄ fix ──► verify ──► done
                    ▲            │  │
                    └─feedback───┘  └── approve (run_id) ──►
```

Every call returns quickly with a small JSON result. The plan, diffs, reviews and logs stay in the run folder, so they never flood your DSH conversation.

## Calls

### 1. Start a run

```json
{ "task": "What to build, with acceptance criteria and the files involved if you know them" }
```

Before planning, it checks that:
- the folder is a git repo,
- the repo has at least one commit,
- the working tree is clean: commit or stash first, so the review sees only the workflow's own changes.

Then it creates `.workflow/runs/<run_id>/`, runs the planner, and returns `awaiting_approval`.

Before the plan is accepted the engine checks `tasks.json`: every task must list its exact repo-relative file paths in `files`. A plan that misses them is sent back to the planner once for correction; if it still misses them, the run continues with a coarse checklist and a warning in the result. The engine renders `TODO.md` — the live checklist — from the tasks.

### 2. Approve, change, or edit the plan

| Action | Call |
|---|---|
| Approve | `{ "run_id": "<run_id>" }` |
| Ask for changes | `{ "run_id": "<run_id>", "feedback": "what to change" }`, which returns a revised plan, still awaiting approval |
| Edit it yourself | Edit `plan.md` or `tasks.json` in the run folder, then approve. `tasks.json` is re-read on approval. |

Splitting a task that is too big in `tasks.json` is the cheapest fix there is.

### 3. Let it run

After approval, one call runs implement, review/fix and verify through to the end, and returns `done` or `done_with_issues`.

### 4. Resume

Call `{ "run_id": "<run_id>" }` again at any time:
- **After a failure,** it resumes at the failed phase. Finished tasks are skipped, and a retried task is told to continue from the changes already on disk.
- **After a finished run,** it returns the same result again, with no model calls.
- **From a new DSH conversation,** it works the same way. The run lives in the repo, not in the conversation.

You can pass `plan_model` or `implement_model` when resuming to switch models for the rest of the run.

## Parameters

All optional, but you need a `task` to start or a `run_id` to continue.

| Parameter | Default | Meaning |
|---|---|---|
| `task` | – | What to build. Starts a new run. |
| `run_id` | – | Continue, approve or resume an existing run. |
| `feedback` | – | With `run_id`, while awaiting approval: revise the plan. |
| `repo` | DSH workspace | Repository folder. |
| `plan_model` | `radiance/qwen4-35b-a3b-iq4r` | Model for plan, review and verify. |
| `implement_model` | `radiance/qwen4-35b-a3b-iq4r` | Model for implement and fix. |
| `auto_approve` | `false` | `true` skips the approval stop. |
| `fix_until` | `HIGH` | Fix cycles continue while findings at or above this level remain: `CRITICAL`, `HIGH`, `MEDIUM` or `LOW`. |
| `max_fix_cycles` | `3` | Most fix cycles per run. |
| `review_batch_size` | `12` | Changed files per reviewer subagent. |
| `fix_batch_size` | `8` | Findings per fixer subagent. |

Defaults live in `DEFAULTS` in `src/workflow.js`. The host can override them (`host.defaults`), and call parameters override both. Model values are `provider/model` routes: they must match a route configured in DSH and be allowed for subagents.

## What comes back

| `status` | Meaning | What to do |
|---|---|---|
| `blocked` | Could not start: not a git repo, no commits, dirty tree, unknown `run_id`, or neither `task` nor `run_id` given | Read `reason` and fix it |
| `awaiting_approval` | Plan written | Read `plan_file` and `todo_file`; approve, send feedback, or edit |
| `failed` | A phase threw an error after retries (2 retries, with backoff) | Fix the cause, call again with `run_id` |
| `done` | Finished: review parsed, no blocking findings, tests did not fail and were found, build did not fail | Read `git diff`, commit |
| `done_with_issues` | Finished, but something is left | Read `report_file` and the latest file in `reviews/` |

Example of a finished result:

```json
{
  "status": "done_with_issues",
  "run_id": "20261225-101500-add-rate-limiting-to-post-login",
  "run_dir": ".workflow/runs/20261225-101500-add-rate-limiting-to-post-login",
  "phase": "done",
  "summary": {
    "tasks_done": "3/3",
    "findings": { "CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 0 },
    "fix_cycles": 3,
    "review_stop_reason": "reached max_fix_cycles (3)",
    "verify": { "tests": "pass", "build": "pass", "lint": "none", "failures": [] }
  },
  "report_file": ".workflow/runs/.../report.md",
  "todo_file": ".workflow/runs/.../TODO.md",
  "next_step": "See .../report.md and the latest file in .../reviews/ for what is left."
}
```

The review/fix loop stops when any of these is true (`review_stop_reason`):
- no findings at `fix_until` or above remain;
- `max_fix_cycles` is reached;
- a fix cycle did not lower the severity score;
- the review output could not be parsed. This always ends as `done_with_issues`, never as a silent pass.

## The run folder

`.workflow/` is added to `.git/info/exclude`, so it stays out of `git status` and the reviewed diff without touching your `.gitignore`.

```
.workflow/runs/<run_id>/
  state.json            phase, tasks, findings summary, history (the source of truth for resuming)
  task.md               your task
  plan.md               the plan (editable before approval)
  tasks.json            ordered tasks (editable before approval)
  TODO.md               live checklist rendered from tasks.json (ticked as tasks complete)
  notes/T<n>.md         what each implement task did, for later tasks and the reviewer
  notes/fixes.md        per finding: fixed or not, and why
  reviews/cycle-<n>.json            merged findings of review cycle n
  reviews/cycle-<n>-batch-<m>.json  one reviewer's findings when the diff was split
  verify.json           tests / build / lint result
  report.md             human-readable summary
```

## Which model does what

| Phase | Model | Subagents |
|---|---|---|
| plan | `plan_model` | 1 (plus 1 per feedback round or plan correction) |
| implement | `implement_model` | 1 per task, each with a fresh context |
| review | `plan_model` | 1 per `review_batch_size` changed files, per cycle |
| fix | `implement_model` | 1 per `fix_batch_size` findings, per cycle |
| verify | `plan_model` | 1 |

Subagents are given file paths, not pasted content, and reply in 80–150 words with the detail in files. See [context-management.md](context-management.md).

## Running locally

For llama.cpp with several models in `models.ini` and `--models-max 1`:

- **Model names:** set `plan_model` and `implement_model` to the names in your `models.ini`. The defaults are hosted model names and will not resolve locally. Change `DEFAULTS` in `src/workflow.js` once, rather than passing them on every call.
- **Model switches:** a typical run switches models about 6 times (plan → implement → review → fix → review → …). Each switch reloads a model and loses the prompt cache. Setting both parameters to the same model avoids all of them, at the cost of self-review blind spots.
- **Context size:** the planner can reach about 37k tokens of context on a medium task. Give the plan model `-c` of at least 40k, or the harness will compact, which costs more than it saves.
- **Small-context coder (around 32k):** lower `review_batch_size` to about 5 and `fix_batch_size` to about 4, and ask in `feedback` for more, smaller tasks.
- **Thinking:** thinking is about half of all generated tokens. Cap it on the server (`--reasoning-budget`) where your build supports it. More server settings are in [local-model-prompts.md](local-model-prompts.md#server-tuning-no-code-do-any-time).

## Planned (not built yet)

From [dev-workflow-arch.md](../dev-workflow-arch.md); each is a step in [local-model-prompts.md](local-model-prompts.md):

| Step | Adds |
|---|---|
| 1 | The DSH tool uses this engine (makes everything on this page usable from DSH) |
| 2 | `usage.jsonl` per run and token totals in the result |
| 3 | Verify runs `commands.json` in code: no model call when tests pass |
| 4 | Per-phase `max_tokens` and thinking settings; quieter tool output |
| 5 | Repo map for the planner, file context packs for implement and fix |
| 6 | `review_model` and `rereview_scope` |
| 7 | Features with `depends_on` in `tasks.json` |
| 8 | Git checkpoints on a `workflow/<run_id>` branch (`checkpoint_mode`) |
| 9 | `action: "status"` and `handoff.md`, with no model calls |
