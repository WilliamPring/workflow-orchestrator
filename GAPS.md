# Workflow Plugin: Gap Analysis

Status of each gap from the original analysis.
- **Engine** means it is solved in `src/workflow.js` and its modules, which are committed and tested but not yet wired into the DSH tool.
- **Planned** means it is a step in [docs/local-model-prompts.md](docs/local-model-prompts.md).

The DSH tool itself (`src/tools/workflow-orchestrator.js`) still has every gap until step 1 wires in the engine.

> An earlier version of this file marked Priority 1 as "all fixed", including an approval gate via `ask_user_question`. That was not accurate: no approval API is called anywhere in `src/`. The engine's approval works differently. It stops and returns `awaiting_approval`, and approval is a second call with the `run_id`.

| # | Gap | Status | How |
|---|---|---|---|
| 1 | Error handling and recovery | **Engine** | 2 retries with backoff per subagent call. On failure: status `failed`, state saved, resume with `run_id`, finished tasks skipped, and a retry continues from the changes already on disk. |
| 2 | Fragile fix-cycle logic | **Engine** | Severity-based (`fix_until`, default `HIGH`). Stops at `max_fix_cycles`, or when a cycle does not lower the severity score. Unparseable reviews end as `done_with_issues`. |
| 3 | No scope control | **Partly engine** | The planner explores only what the task needs; small tasks are encouraged. Repo map and cached repo profile: **planned** (step 5). |
| 4 | No parallelism | **Open** | Deliberately not planned. With one model loaded at a time (`--models-max 1`), parallel subagents would compete for the same GPU and thrash the cache. Revisit if you run several models at once. |
| 5 | Approval flow | **Engine** | Stops after planning. Feedback re-plans instead of aborting; you can edit `plan.md` and `tasks.json` before approving. `auto_approve` skips the stop. |
| 6 | No state persistence | **Engine** | `.workflow/runs/<id>/state.json`, written atomically after every step. Resumes from any conversation. |
| 7 | Limited reporting | **Engine** | `report.md`, review JSON files, `verify.json`, and a small JSON result. |
| 8 | No cost or time awareness | **Planned** | Step 2 (`usage.jsonl`, totals in the result). A cost model already exists: `bench/token-model.mjs`. |
| 9 | `plan_model` not used | **Engine** | Used for plan, review and verify; `implement_model` for implement and fix. Saved in `state.json`. |
| 10 | Fake approval gate | **Engine** | The real stop described in row 5. It does not need a DSH approval API. |
| 11 | No workspace isolation | **Partly engine** | Refuses to start on a dirty tree, never commits, and reviews only its own diff. Work branch and checkpoints: **planned** (step 8). |
| 12 | Progress feedback | **Engine** | `host.progress` messages per task, review batch and fix cycle ("implementing T2 (2/4): …"). |
| 13 | Interactive vs batch mode | **Engine** | Interactive by default (approval stop). `auto_approve: true` gives batch mode. |
| 14 | Configuration complexity | **Engine** | Only `task` or `run_id` is needed; everything else has defaults in `DEFAULTS`. |

## Still open

- **Wiring the engine into the DSH tool** (step 1). Until then, nothing above is usable from DSH.
- **Model names:** the defaults are hosted model names. On local llama.cpp they must match `models.ini`.
- **Token savings:** modeled, not measured. The plan saves about 38% of tokens as written, and about 60% needs the extra levers in [dev-workflow-arch.md](dev-workflow-arch.md). Step 2 plus one real run settles which figure is right.

## Answers to the original questions

1. **Branch or current branch?** The current branch for now, with nothing committed. Step 8 adds a `workflow/<run_id>` work branch.
2. **Approval rejections?** Feedback re-plans; there is no abort path.
3. **What is "done" for fix cycles?** No findings at `fix_until` or above, or one of the stop conditions in row 2.
4. **Maximum runtime?** Not enforced. Step 3 adds a timeout for test and build commands, and step 2 makes the time visible.
5. **Progress detail?** One line per task, review batch and fix cycle.
