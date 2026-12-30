# Context management

How to call the tool is in [usage.md](usage.md). The token evidence behind these rules is in [dev-workflow-arch.md](../dev-workflow-arch.md#token-evidence-node-benchtoken-modelmjs).

Every model has a fixed context window: the prompt, every file it reads, every command output and every message it writes all count against it. When an agent fills it, the harness truncates or compacts the conversation, and the agent loses things. Usually it loses the plan, the acceptance criteria, or what it already changed. The symptoms are familiar: work redone, the plan half-followed, "I've completed the task" when it hasn't.

A one-shot "implement this whole feature" agent hits that limit sooner or later. This plugin is built so that no single agent has to hold the whole job.

## The six rules the plugin follows

1. **State lives on disk, not in the conversation.** The plan, task list, notes, findings and progress are files in `.workflow/runs/<id>/` (`TODO.md` is the live checklist rendered from the task list). If an agent forgets something, it can read it back. If the whole session dies, `run_id` resumes from `state.json`.

2. **Paths, not pasted content.** Prompts say "the plan is at `plan.md`, read the sections for your task". They don't paste the plan. A 3,000-word plan pasted into ten prompts costs 30,000 words. A path costs one line.

3. **A fresh subagent per unit of work.** Each implementation task, each review batch and each fix batch starts with an empty context. Task 6 isn't carrying the file reads from tasks 1–5. Handoffs go through `notes/T<n>.md`.

4. **Small replies.** Every subagent writes detail to a file and replies in 80–150 words. The reply is what flows back into the orchestrator, and the orchestrator's return to you is a small JSON summary rather than the plan, diff and review text.

5. **Explore only what the task needs.** The planner is told to start from the docs and the directories the task touches, and to stop exploring once it can plan. Every subagent gets the same rules: search before reading, read big files in parts, don't paste output, and if the work is too big, finish a coherent part and write down what's left.

6. **Split the review.** The changed files are split into batches (`review_batch_size`, default 12 files) and each batch gets its own reviewer. Fixes are batched the same way (`fix_batch_size`, default 8 findings).

## Writing tasks that fit

The plugin can only do so much. Task size is still the biggest lever.

- **Give acceptance criteria.** "Add rate limiting" leads to open-ended exploration. "5 attempts/min per IP on POST /login, return 429 with Retry-After, tests for the limit and the reset" tells the planner exactly what to look for.
- **Name the area if you know it.** "The login route is in `src/auth/routes.ts`" saves the planner a search of the whole repo.
- **One feature per run.** If the plan comes back with more than about 8 tasks, give feedback to cut the scope, or split it into several runs.
- **Edit `tasks.json` before approving** if a task is too big. Splitting "T3: implement everything in the service layer" into three tasks is the cheapest fix there is.
- **Big refactors:** run them in slices (one module per run), each committed before the next. Every run reviews against its own start commit, so each review stays small.

## Signs a run hit the limit anyway

- A `notes/T<n>.md` says work is left over, or is missing entirely.
- The review finds "missed requirement" findings on things the plan covered.
- `done_with_issues` with `review output could not be parsed`. This usually means the reviewer ran out of room before it wrote its JSON.

What to do: split the task (edit `tasks.json`, or start a smaller run), or lower `review_batch_size` if your models have small windows.

## Tuning for small-context models

If your `implement_model` has a small window (say 32k):
- Ask in `feedback` for more, smaller tasks ("one file per task where possible").
- Lower `review_batch_size` to around 5 and `fix_batch_size` to around 4. Both are set in `DEFAULTS` in `src/workflow.js`, and both can also be passed as parameters.
- Use a larger-context model for `plan_model`. Planning and review read more of the codebase than implementation does.

## Measuring it

Token use is modeled today, not measured: run `node --no-warnings bench/token-model.mjs` for the model. Real per-call numbers come with step 2 of [local-model-prompts.md](local-model-prompts.md), which writes `usage.jsonl` to each run folder and adds token totals to the result.
