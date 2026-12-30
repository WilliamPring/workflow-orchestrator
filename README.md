# Dev Workflow Orchestrator

A DSH plugin that runs a development task through **plan → approve → implement → review ⇄ fix → verify**, using one model for thinking work and another for coding. It is built to keep every model inside its context window, and to use as few tokens as possible on a local llama.cpp setup.

## Status: read this first

| Part | State |
|---|---|
| Workflow engine (`src/workflow.js`, `run-state.js`, `findings.js`, `prompts.js`) | Built, 18 tests passing |
| DSH tool (`src/tools/workflow-orchestrator.js`) | Wired to the engine and registered in DSH. It drives the engine through the subagents service: `host.subagent` calls `ctx.subagents.startActivation`, and `execute` calls `runWorkflow`. |
| Wiring the tool to the engine | Done (step 1 in [`docs/local-model-prompts.md`](docs/local-model-prompts.md)) |
| Token telemetry, verify in code, repo map, features, git checkpoints, handoff | Planned: steps 2–9 |

The usage described below applies to the workflow-orchestrator tool in DSH.

## How it works in one minute

1. **You give it a task.** It checks that you are in a git repo with a clean working tree, creates a run folder at `.workflow/runs/<run_id>/`, and a planner writes `plan.md` and `tasks.json`. The engine renders `TODO.md` from them: a checklist with exact file paths, ticked as tasks complete.
2. **It stops for your approval.** Read the plan; you can edit `plan.md` or `tasks.json` directly. Approve, or send feedback to get a revised plan.
3. **It implements.** Each task gets a fresh subagent with an empty context, which leaves a short note for the tasks after it.
4. **It reviews and fixes.** Reviewers write their findings as JSON. Fix cycles run while findings at `HIGH` or above remain, up to 3 cycles, and stop early if a cycle makes no progress.
5. **It verifies.** Tests, build and lint run, and a `report.md` is written. Nothing is committed: you read `git diff` and commit yourself.

If anything fails, call it again with the same `run_id`. It resumes where it stopped, and finished tasks are not redone.

## The flow: what runs, what reads, what writes

```
you:  { task: "Add rate limiting ..." }
        │
        ▼
┌─ PLAN ─────────────────────────────────────────────────
│ 1 planner subagent                            plan_model
│   reads   task.md · README/docs · the dirs the task touches
│   writes  plan.md · tasks.json
└─ engine renders TODO.md from tasks.json (ticked as tasks complete)
        │
        ▼
  AWAITING_APPROVAL   you: approve │ feedback │ edit plan.md / tasks.json
        │
        ▼
┌─ IMPLEMENT ────────────────────────────────────────────
│ one fresh subagent per task, in order        implement_model
│   T1  reads   task.md · plan.md · tasks.json · notes/
│       writes  code + tests · notes/T1.md
│   T2  reads   notes/T1.md (if relevant)
│       writes  code + tests · notes/T2.md      …and so on
└─
        ▼
┌─ REVIEW ⇄ FIX ─────────────────────────────────────────
│ reviewer            reads   git diff <base commit>
│                     writes  reviews/cycle-N[-batch-M].json (findings)
│ fixer (if HIGH+)    reads   the findings file
│                     writes  code edits · appends notes/fixes.md
│ repeat until: no HIGH+ findings │ max_fix_cycles (3) │ score not dropping
└─
        ▼
┌─ VERIFY ───────────────────────────────────────────────
│ 1 verify subagent                              plan_model
│   runs    full tests · build · lint (commands from the plan, else found)
│   writes  verify.json · report.md
└─
        ▼
done / done_with_issues
you:  read git diff · commit yourself — nothing is auto-committed
```

In the DSH GUI the subagents appear as `workflow plan`, `workflow T1`, `workflow review 1`, `workflow fix 1`, `workflow verify`. Every file above lives in the run folder; its full layout is in [docs/usage.md](docs/usage.md#the-run-folder).

## Notes: how agents hand off to each other

Every implementer starts with an **empty context**: T3 knows nothing about what T1 and T2 did. The `notes/` folder is their shared memory:

- Each implement task ends by writing `notes/T<n>.md`: files changed, tests run and their result, anything later tasks or the reviewer must know.
- The next task's prompt points at `notes/` with "read if relevant" — the agent reads only what matters, so its context stays small.
- Fixers append to `notes/fixes.md`: per finding id, fixed / not fixed and why, including findings they rejected.
- If a task is too big to finish, the agent writes what is left into its notes file instead of losing the work.

Why notes instead of pasting earlier work into prompts: prompts stay tiny (a path, not content), and each agent reads only the notes relevant to it. The same idea runs through the whole workflow — goal, plan, tasks, findings and verification results are all files on disk, and every subagent gets paths, never pasted content.

## Quick start

In a DSH conversation, in the repo you want to change:

```text
Use the workflow-orchestrator tool with task:
"Add rate limiting to POST /login: 5 attempts per minute per IP, return 429 with Retry-After.
Tests for the limit and the reset. The route is in src/auth/routes.ts."
```

It returns `awaiting_approval` with a `run_id`, the task list and `todo_file`. Then:

| You want to | Call the tool with |
|---|---|
| Approve the plan | `{ "run_id": "<run_id>" }` |
| Change the plan | `{ "run_id": "<run_id>", "feedback": "Split T2 into two tasks; skip the admin UI" }` |
| Resume after a failure | `{ "run_id": "<run_id>" }` |
| Skip the approval stop | `{ "task": "...", "auto_approve": true }` |

The full parameter list, return values and run folder layout are in **[docs/usage.md](docs/usage.md)**.

## Models

Two model slots, set per call or as defaults. Both default to `radiance/qwen4-35b-a3b-iq4r`; any allowed route can be passed per call to switch, e.g. `llama-local/Qwen3-Coder`.

| Parameter | Used for | Default |
|---|---|---|
| `plan_model` | plan, review, verify | `radiance/qwen4-35b-a3b-iq4r` |
| `implement_model` | implement, fix | `radiance/qwen4-35b-a3b-iq4r` |

Models are `provider/model` routes and must match a route configured in DSH and allowed for subagents. On a local llama.cpp setup, these must be the model names from your `models.ini`, or every call fails. With `--models-max 1`, each switch between the two models reloads a model. See [docs/usage.md#running-locally](docs/usage.md#running-locally).

## Writing tasks that work

The biggest lever on quality and token use is the task itself:
- **Give acceptance criteria.** "Add rate limiting" leads to open-ended exploration; numbers and status codes do not.
- **Name the files or area** if you know them.
- **One feature per run.** If the plan has more than about 8 tasks, send feedback to cut it, or split the work into several runs.

More in [docs/context-management.md](docs/context-management.md).

## Documentation

| Doc | What it is for |
|---|---|
| [docs/usage.md](docs/usage.md) | How to call the tool: parameters, statuses, run folder, recovery, local setup |
| [docs/context-management.md](docs/context-management.md) | Why the workflow is shaped the way it is, and how to size tasks |
| [dev-workflow-arch.md](dev-workflow-arch.md) | Architecture plan and token-savings evidence |
| [docs/local-model-prompts.md](docs/local-model-prompts.md) | Step-by-step prompts for building the rest with your local model |
| [GAPS.md](GAPS.md) | Known gaps and what is fixed |
| [PLAN.md](PLAN.md) | Original plan (superseded, kept for history) |

## Installation

`package.json` declares a DSH bundle with `src/index.js` as its manifest, and `cordis.patch.yml` holds the tool's DSH definition. Install it as a local plugin from this folder, using DSH's plugin install for local paths, for example:

```bash
git clone git@github.com:WilliamPring/workflow-orchestrator.git
dsh plugin install file:///path/to/workflow-orchestrator
```

The exact install command depends on your DSH version.

## Development

```bash
node --test test/*.test.js     # engine tests; uses a fake model, no LLM needed
node --no-warnings bench/token-model.mjs   # token cost model: current engine vs optimized design
```

There is no build step. `npm test` runs the engine tests (`node --test test/*.test.js`).

## License

MIT
