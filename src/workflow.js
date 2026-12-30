// The workflow: plan -> (approval) -> implement -> review <-> fix -> verify.
//
// This module has no dependency on the DSH plugin API. It talks to the host
// through a small object, so it can be tested with a fake host:
//   host.subagent(prompt, { workdir, model, label }) -> Promise<string>  (required)
//   label is a short tag for the child ("plan", "T3", "review 2", "verify"); hosts may use it for display.
//   host.progress(message)                                          (optional)
//   host.cwd, host.defaults, host.retryDelayMs                      (optional)

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { atOrAbove, countBySeverity, parseFindings, renumber, score } from "./findings.js";
import { createRun, excludeFromGit, loadRun, readIfExists, readTasks, renderTodo, saveState, WORKFLOW_DIR } from "./run-state.js";
import * as prompts from "./prompts.js";

export const DEFAULTS = {
  plan_model: "radiance/qwen4-35b-a3b-iq4r", // planning, review, verification
  implement_model: "radiance/qwen4-35b-a3b-iq4r", // implementation and fixes
  auto_approve: false, // false: stop after planning so a human can approve
  fix_until: "HIGH", // fix cycles continue while findings at or above this remain
  max_fix_cycles: 3,
  review_batch_size: 12, // files per reviewer subagent
  fix_batch_size: 8, // findings per fixer subagent
};

function git(repo, args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function definedOnly(obj) {
  return Object.fromEntries(Object.entries(obj ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ""));
}

export async function withRetry(fn, { retries = 2, delayMs = 1000, onRetry } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt > retries) throw error;
      onRetry?.(attempt, error);
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
}

export async function runWorkflow(params, host) {
  if (typeof host?.subagent !== "function") throw new Error("workflow host must provide subagent(prompt, options)");
  const opts = { ...DEFAULTS, ...definedOnly(host.defaults), ...definedOnly(params) };
  const progress = (msg) => (host.progress ?? console.log)(`[workflow] ${msg}`);

  // ---- locate the repo and the run -------------------------------------------------
  let repo;
  try {
    repo = git(path.resolve(opts.repo || host.cwd || process.cwd()), ["rev-parse", "--show-toplevel"]);
  } catch {
    return { status: "blocked", reason: "Not a git repository. The workflow needs git to isolate and review its changes." };
  }

  let run;
  if (opts.run_id) {
    try {
      run = loadRun(repo, opts.run_id);
    } catch (e) {
      return { status: "blocked", reason: e.message };
    }
  } else {
    if (!opts.task) return { status: "blocked", reason: "Give a task, or a run_id to resume." };
    excludeFromGit(repo);
    if (git(repo, ["status", "--porcelain"])) {
      return {
        status: "blocked",
        reason: "The working tree has uncommitted changes. Commit or stash them first, so the review sees only the workflow's own changes.",
      };
    }
    let base;
    try {
      base = git(repo, ["rev-parse", "HEAD"]);
    } catch {
      return { status: "blocked", reason: "The repository has no commits yet. Make an initial commit first." };
    }
    run = createRun(repo, opts.task, {
      base_commit: base,
      models: { plan: opts.plan_model, implement: opts.implement_model },
    });
    progress(`started run ${run.state.id}`);
  }

  const { paths, state } = run;
  if (state.tasks.length) renderTodo(paths, state); // keeps TODO.md in sync when resuming
  const models = {
    plan: params?.plan_model ?? state.models?.plan ?? opts.plan_model,
    implement: params?.implement_model ?? state.models?.implement ?? opts.implement_model,
  };
  const save = () => saveState(paths, state);
  const note = (event) => state.history.push({ at: new Date().toISOString(), phase: state.phase, event });
  const call = (prompt, model, label) =>
    withRetry((attempt) => host.subagent(typeof prompt === "function" ? prompt(attempt) : prompt, { workdir: repo, model, label }), {
      delayMs: host.retryDelayMs ?? 1000,
      onRetry: (attempt, e) => progress(`${label}: attempt ${attempt} failed (${e.message}), retrying`),
    });

  if (state.phase === "done") return result(repo, paths, state);
  delete state.error;

  try {
    // ---- 1. plan ------------------------------------------------------------------
    const replan = opts.feedback && state.phase === "awaiting_approval";
    if (state.phase === "plan" || replan) {
      progress(replan ? "revising plan with your feedback" : "planning");
      let correction = null;
      for (let attempt = 1; ; attempt++) {
        await call(
          prompts.planPrompt({ paths, feedback: replan ? opts.feedback : null, correction, previousPlanExists: fs.existsSync(paths.plan) }),
          models.plan,
          "plan",
        );
        if (!readIfExists(paths.plan).trim()) throw new Error(`planner did not write ${paths.plan}`);
        const tasks = readTasks(paths);
        const missing = tasks.filter((t) => !t.files.length);
        if (!missing.length || attempt >= 2) {
          if (missing.length) {
            state.warnings = [...new Set([...(state.warnings ?? []), `planner gave no exact file paths for ${missing.map((t) => t.id).join(", ")}; continuing with a coarse checklist`])];
          }
          state.tasks = tasks;
          break;
        }
        correction = `tasks.json is invalid: ${missing.map((t) => t.id).join(", ")} have no "files" array. Every task must list its exact repo-relative file paths in "files". Rewrite both files now.`;
        progress(`plan rejected: ${missing.map((t) => t.id).join(", ")} lack exact file paths; asking the planner to fix them`);
      }
      renderTodo(paths, state);
      state.phase = "awaiting_approval";
      note(replan ? "plan revised" : "plan written");
      save();
      if (!opts.auto_approve) return result(repo, paths, state);
    }

    if (state.phase === "awaiting_approval") {
      // Calling again with the run_id and no feedback is the approval.
      state.phase = "implement";
      note(opts.auto_approve && !opts.run_id ? "plan auto-approved" : "plan approved");
      // The user may have edited tasks.json by hand while reviewing.
      state.tasks = readTasks(paths);
      renderTodo(paths, state);
      save();
    }

    // ---- 2. implement: one fresh subagent per task --------------------------------------
    if (state.phase === "implement") {
      const total = state.tasks.length;
      for (const [i, task] of state.tasks.entries()) {
        if (task.status === "done") continue;
        progress(`implementing ${task.id} (${i + 1}/${total}): ${task.title}`);
        task.status = "in_progress";
        save();
        await call((attempt) => prompts.implementPrompt({ paths, task, attempt }), models.implement, task.id);
        task.status = "done";
        renderTodo(paths, state);
        save();
      }
      state.phase = "review";
      note("implementation done");
      save();
    }

    // ---- 3. review <-> fix -----------------------------------------------------------
    if (state.phase === "review") {
      let previousScore = null;
      for (;;) {
        const review = await reviewChanges({ repo, paths, state, opts, models, call, progress });
        const blocking = atOrAbove(review.findings, opts.fix_until);
        state.findings = { counts: countBySeverity(review.findings), score: score(review.findings), parsed: review.parsed, file: review.file, blocking: blocking.length };
        save();

        let stop = null;
        if (!review.parsed) stop = "review output could not be parsed: check the review files by hand";
        else if (!blocking.length) stop = `no findings at ${opts.fix_until} or above`;
        else if (state.fix_cycles >= opts.max_fix_cycles) stop = `reached max_fix_cycles (${opts.max_fix_cycles})`;
        else if (previousScore !== null && score(blocking) >= previousScore) stop = "last fix cycle did not reduce the findings";
        if (stop) {
          state.stop_reason = stop;
          note(`review loop stopped: ${stop}`);
          break;
        }

        previousScore = score(blocking);
        state.fix_cycles++;
        const batches = chunk(blocking.map((f) => f.id), opts.fix_batch_size);
        for (const [i, ids] of batches.entries()) {
          progress(`fix cycle ${state.fix_cycles}: fixing ${ids.length} finding(s)${batches.length > 1 ? ` (batch ${i + 1}/${batches.length})` : ""}`);
          await call(prompts.fixPrompt({ paths, findingsFile: review.file, ids }), models.implement, `fix ${state.fix_cycles}`);
        }
        note(`fix cycle ${state.fix_cycles} done`);
        save();
      }
      state.phase = "verify";
      save();
    }

    // ---- 4. verify --------------------------------------------------------------------
    if (state.phase === "verify") {
      progress("verifying: tests and build");
      if (fs.existsSync(paths.verify)) fs.rmSync(paths.verify);
      const reply = await call(prompts.verifyPrompt({ paths }), models.plan, "verify");
      state.verify = parseVerify(readIfExists(paths.verify) || reply);
      state.phase = "done";
      note("verified");
      save();
    }
  } catch (error) {
    state.error = { phase: state.phase, message: error.message };
    note(`failed: ${error.message}`);
    save();
  }

  return result(repo, paths, state);
}

async function reviewChanges({ repo, paths, state, opts, models, call, progress }) {
  state.review_cycle++;
  const cycle = state.review_cycle;
  const file = path.join(paths.reviews, `cycle-${cycle}.json`);
  const changed = [
    ...new Set([
      ...git(repo, ["diff", "--name-only", state.base_commit]).split("\n"),
      ...git(repo, ["ls-files", "--others", "--exclude-standard"]).split("\n"),
    ]),
  ].filter((f) => f && !f.startsWith(`${WORKFLOW_DIR}/`));

  if (!changed.length) {
    progress("review: no changed files");
    state.warnings = [...new Set([...(state.warnings ?? []), "the workflow made no file changes"])];
    fs.writeFileSync(file, JSON.stringify({ findings: [] }, null, 2));
    return { findings: [], parsed: true, file };
  }

  // Large diffs are split across reviewers so no single reviewer has to hold all of it.
  const batches = chunk(changed, opts.review_batch_size);
  const all = [];
  let parsed = true;
  for (const [i, files] of batches.entries()) {
    progress(`review cycle ${cycle}: ${files.length} file(s)${batches.length > 1 ? ` (batch ${i + 1}/${batches.length})` : ""}`);
    const outFile = path.join(paths.reviews, `cycle-${cycle}-batch-${i + 1}.json`);
    const batch = batches.length > 1 ? { index: i + 1, total: batches.length } : null;
    const reply = await call(prompts.reviewPrompt({ paths, baseCommit: state.base_commit, files, outFile, batch }), models.plan, `review ${cycle}`);
    const r = parseFindings(readIfExists(outFile) || reply);
    parsed &&= r.parsed;
    all.push(...r.findings);
  }
  const findings = renumber(all);
  fs.writeFileSync(file, JSON.stringify({ findings }, null, 2));
  return { findings, parsed, file };
}

function parseVerify(text) {
  const candidates = [text, ...[...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1])];
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (v && typeof v === "object") return { tests: v.tests ?? "unknown", build: v.build ?? "unknown", lint: v.lint ?? "unknown", failures: v.failures ?? [] };
    } catch {
      /* next */
    }
  }
  return { tests: "unknown", build: "unknown", lint: "unknown", failures: ["verification output could not be parsed"] };
}

/** The tool's return value. Deliberately small: details stay in the run directory. */
function result(repo, paths, state) {
  const rel = path.relative(repo, paths.dir);
  const base = { run_id: state.id, run_dir: rel, phase: state.phase };

  if (state.error) {
    return {
      status: "failed",
      ...base,
      error: state.error.message,
      next_step: `Fix the cause, then call again with run_id "${state.id}" to resume from the ${state.error.phase} phase. Completed tasks are not redone.`,
    };
  }

  if (state.phase === "awaiting_approval") {
    return {
      status: "awaiting_approval",
      ...base,
      plan_file: path.join(rel, "plan.md"),
      todo_file: path.join(rel, "TODO.md"),
      tasks: state.tasks.map((t) => `${t.id}: ${t.title}`),
      next_step: `Read ${path.join(rel, "plan.md")} (you may edit it or tasks.json directly; ${path.join(rel, "TODO.md")} is the rendered checklist). To approve, call again with run_id "${state.id}". To change it, call with run_id and feedback.`,
    };
  }

  const v = state.verify ?? {};
  const f = state.findings ?? {};
  const ok = state.phase === "done" && f.parsed !== false && !f.blocking && v.tests !== "fail" && v.build !== "fail" && v.tests !== "unknown";
  const summary = {
    tasks_done: `${state.tasks.filter((t) => t.status === "done").length}/${state.tasks.length}`,
    findings: f.counts,
    fix_cycles: state.fix_cycles,
    review_stop_reason: state.stop_reason,
    verify: v,
    warnings: state.warnings,
  };
  writeReport(paths, state, ok, summary);
  return {
    status: ok ? "done" : "done_with_issues",
    ...base,
    summary,
    report_file: path.join(rel, "report.md"),
    todo_file: path.join(rel, "TODO.md"),
    next_step: ok
      ? "Review the diff (git diff) and commit when happy."
      : `See ${path.join(rel, "report.md")} and the latest file in ${path.join(rel, "reviews")}/ for what is left.`,
  };
}

function writeReport(paths, state, ok, summary) {
  const lines = [
    `# Workflow run ${state.id}`,
    "",
    `Result: **${ok ? "done" : "done with issues"}**`,
    `Base commit: ${state.base_commit}`,
    "",
    "## Tasks",
    ...state.tasks.map((t) => `- [${t.status === "done" ? "x" : " "}] ${t.id}: ${t.title}`),
    "",
    "## Review",
    `- Findings (latest review): ${JSON.stringify(summary.findings)}`,
    `- Fix cycles: ${state.fix_cycles}`,
    `- Stopped because: ${state.stop_reason ?? "n/a"}`,
    `- Latest findings file: ${state.findings?.file ?? "n/a"}`,
    "",
    "## Verification",
    `- Tests: ${summary.verify.tests}, build: ${summary.verify.build}, lint: ${summary.verify.lint}`,
    ...(summary.verify.failures ?? []).map((x) => `  - ${x}`),
    ...(summary.warnings?.length ? ["", "## Warnings", ...summary.warnings.map((w) => `- ${w}`)] : []),
    "",
    "## History",
    ...state.history.map((h) => `- ${h.at} [${h.phase}] ${h.event}`),
    "",
  ];
  fs.writeFileSync(paths.report, lines.join("\n"));
}
