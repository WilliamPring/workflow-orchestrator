// Run directory and state on disk.
//
// Everything a run produces lives in <repo>/.workflow/runs/<run_id>/ so that
// subagents can be handed file paths instead of pasted text, and so a run can
// be resumed after a crash, a context reset or a new session.

import fs from "node:fs";
import path from "node:path";

export const WORKFLOW_DIR = ".workflow";

function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "run";
}

function timestamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/** Keep .workflow/ out of git status and out of the reviewed diff, without touching .gitignore. */
export function excludeFromGit(repo) {
  const exclude = path.join(repo, ".git", "info", "exclude");
  if (!fs.existsSync(path.join(repo, ".git"))) return;
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
  if (!current.split("\n").some((l) => l.trim() === `/${WORKFLOW_DIR}/`)) {
    fs.appendFileSync(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}/${WORKFLOW_DIR}/\n`);
  }
}

export function runPaths(dir) {
  return {
    dir,
    state: path.join(dir, "state.json"),
    task: path.join(dir, "task.md"),
    plan: path.join(dir, "plan.md"),
    tasks: path.join(dir, "tasks.json"),
    todo: path.join(dir, "TODO.md"),
    notes: path.join(dir, "notes"),
    reviews: path.join(dir, "reviews"),
    verify: path.join(dir, "verify.json"),
    report: path.join(dir, "report.md"),
  };
}

export function createRun(repo, task, extra = {}) {
  excludeFromGit(repo);
  const id = `${timestamp()}-${slugify(task)}`;
  const dir = path.join(repo, WORKFLOW_DIR, "runs", id);
  const p = runPaths(dir);
  fs.mkdirSync(p.notes, { recursive: true });
  fs.mkdirSync(p.reviews, { recursive: true });
  fs.writeFileSync(p.task, `${task}\n`);
  const state = {
    id,
    phase: "plan",
    created_at: new Date().toISOString(),
    tasks: [],
    review_cycle: 0,
    fix_cycles: 0,
    findings: { counts: null, score: null, parsed: true },
    verify: null,
    history: [],
    ...extra,
  };
  saveState(p, state);
  return { paths: p, state };
}

export function loadRun(repo, id) {
  const dir = path.join(repo, WORKFLOW_DIR, "runs", id);
  const p = runPaths(dir);
  if (!fs.existsSync(p.state)) {
    throw new Error(`No workflow run "${id}" in ${path.join(repo, WORKFLOW_DIR, "runs")}`);
  }
  return { paths: p, state: JSON.parse(fs.readFileSync(p.state, "utf8")) };
}

export function saveState(paths, state) {
  state.updated_at = new Date().toISOString();
  const tmp = `${paths.state}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, paths.state);
}

export function readIfExists(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

/** Read tasks.json written by the planner. Falls back to one task covering the whole plan. */
export function readTasks(paths) {
  try {
    const parsed = JSON.parse(readIfExists(paths.tasks));
    const list = Array.isArray(parsed) ? parsed : parsed?.tasks;
    if (Array.isArray(list) && list.length) {
      return list.map((t, i) => ({
        id: String(t.id ?? `T${i + 1}`),
        title: String(t.title ?? t.summary ?? `Task ${i + 1}`),
        files: Array.isArray(t.files) ? t.files.map(String) : [],
        done_when: t.done_when == null ? "" : String(t.done_when),
        status: "pending",
      }));
    }
  } catch {
    /* fall through */
  }
  return [{ id: "T1", title: "Implement the whole plan", files: [], done_when: "", status: "pending" }];
}

/** Render the live TODO.md checklist from the run's tasks: one line per task, exact file paths. */
export function renderTodo(paths, state) {
  const lines = [`# TODO — run ${state.id}`, ""];
  if (!state.tasks.length) lines.push("(no tasks yet — the planner has not run)");
  for (const t of state.tasks) {
    const box = t.status === "done" ? "x" : " ";
    const files = t.files?.length ? ` — files: ${t.files.join(", ")}` : "";
    const done = t.done_when ? ` — done when: ${t.done_when}` : "";
    lines.push(`- [${box}] ${t.id}: ${t.title}${files}${done}`);
  }
  fs.writeFileSync(paths.todo, `${lines.join("\n")}\n`);
}
