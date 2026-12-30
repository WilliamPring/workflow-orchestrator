import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runWorkflow } from "../src/workflow.js";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
let repo;

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "wf-test-"));
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "README.md"), "# demo\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
});

/**
 * Fake host. Recognises each prompt kind and does what a well-behaved subagent
 * would: write the files it was asked to write. `script` overrides behaviour.
 */
function fakeHost(script = {}) {
  const calls = [];
  const reviews = [...(script.reviews ?? [[]])];
  const host = {
    retryDelayMs: 0,
    progress: () => {},
    async subagent(prompt, opts) {
      const kind = /planning/.test(prompt) ? "plan" : /implementing ONE task/.test(prompt) ? "implement"
        : /reviewing/.test(prompt) ? "review" : /fixing/.test(prompt) ? "fix" : /final verification/.test(prompt) ? "verify" : "?";
      calls.push({ kind, prompt, model: opts.model, label: opts.label });
      if (script.fail?.(kind, prompt, calls)) throw new Error(`scripted failure in ${kind}`);
      if (kind === "plan") {
        const plan = prompt.match(/1\. (\S+): the plan/)[1];
        const tasks = prompt.match(/2\. (\S+): JSON/)[1];
        fs.writeFileSync(plan, `# Plan\n${/asked for changes/.test(prompt) ? "revised" : "v1"}\n`);
        fs.writeFileSync(tasks, JSON.stringify(script.tasks ?? [{ id: "T1", title: "add a", files: ["src/T1.js"] }, { id: "T2", title: "add b", files: ["src/T2.js"] }]));
      } else if (kind === "implement") {
        const id = prompt.match(/Your task: (\S+)/)[1];
        fs.mkdirSync(path.join(opts.workdir, "src"), { recursive: true });
        fs.writeFileSync(path.join(opts.workdir, "src", `${id}.js`), `export const ${id} = 1;\n`);
      } else if (kind === "review") {
        const out = prompt.match(/Write (\S+) as JSON/)[1];
        const next = reviews.length > 1 ? reviews.shift() : reviews[0];
        if (typeof next === "string") return next; // reply text only, no file written
        fs.writeFileSync(out, JSON.stringify({ findings: next }));
      } else if (kind === "verify") {
        const out = prompt.match(/Write (\S+) as JSON/)[1];
        fs.writeFileSync(out, JSON.stringify(script.verify ?? { tests: "pass", build: "pass", lint: "none", failures: [] }));
      }
      return "ok";
    },
  };
  return { host, calls };
}

test("refuses to start on a dirty working tree", async () => {
  fs.writeFileSync(path.join(repo, "wip.txt"), "x");
  const { host, calls } = fakeHost();
  const r = await runWorkflow({ task: "t", repo }, host);
  assert.equal(r.status, "blocked");
  assert.equal(calls.length, 0);
});

test("stops for approval after planning; the plan is NOT in the return value", async () => {
  const { host, calls } = fakeHost();
  const r = await runWorkflow({ task: "add things", repo }, host);
  assert.equal(r.status, "awaiting_approval");
  assert.deepEqual(r.tasks, ["T1: add a", "T2: add b"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "radiance/qwen4-35b-a3b-iq4r");
  assert.ok(!JSON.stringify(r).includes("# Plan"));
  // .workflow/ must not show up as a change in the user's repo
  assert.equal(git(repo, "status", "--porcelain"), "");
});

test("approve -> one fresh subagent per task -> review -> fix -> clean -> verify", async () => {
  const { host, calls } = fakeHost({
    reviews: [[{ severity: "HIGH", file: "src/T1.js", summary: "bug" }, { severity: "LOW", summary: "nit" }], []],
  });
  const first = await runWorkflow({ task: "add things", repo }, host);
  const r = await runWorkflow({ run_id: first.run_id, repo }, host);

  assert.equal(r.status, "done", JSON.stringify(r));
  assert.deepEqual(calls.map((c) => c.kind), ["plan", "implement", "implement", "review", "fix", "review", "verify"]);
  assert.ok(calls.filter((c) => c.kind === "implement").every((c) => c.model === "radiance/qwen4-35b-a3b-iq4r"));
  assert.equal(r.summary.fix_cycles, 1);
  assert.equal(r.summary.tasks_done, "2/2");
  // prompts carry file paths, not the plan text
  assert.ok(!calls[1].prompt.includes("# Plan"));
  assert.ok(fs.existsSync(path.join(repo, r.report_file)));
  // fix prompt only asks for the HIGH finding, not the LOW one
  assert.match(calls[4].prompt, /Fix only these ids: F1\./);
});

test("each subagent call carries a descriptive label", async () => {
  const { host, calls } = fakeHost({
    reviews: [[{ severity: "HIGH", file: "src/T1.js", summary: "bug" }], []],
  });
  const first = await runWorkflow({ task: "add things", repo }, host);
  await runWorkflow({ run_id: first.run_id, repo }, host);

  assert.deepEqual(
    calls.map((c) => c.label),
    ["plan", "T1", "T2", "review 1", "fix 1", "review 2", "verify"],
  );
});

test("feedback re-plans instead of aborting", async () => {
  const { host, calls } = fakeHost();
  const first = await runWorkflow({ task: "t", repo }, host);
  const r = await runWorkflow({ run_id: first.run_id, feedback: "use a map", repo }, host);
  assert.equal(r.status, "awaiting_approval");
  assert.match(calls[1].prompt, /use a map/);
  assert.match(fs.readFileSync(path.join(repo, r.plan_file), "utf8"), /revised/);
});

test("a failure is resumable and finished tasks are not redone", async () => {
  let failOnce = true;
  const { host, calls } = fakeHost({
    fail: (kind, prompt) => kind === "implement" && /Your task: T2/.test(prompt) && failOnce,
  });
  const first = await runWorkflow({ task: "t", repo, auto_approve: true }, host);
  assert.equal(first.status, "failed");
  assert.equal(first.phase, "implement");
  assert.equal(calls.filter((c) => c.kind === "implement").length, 4); // T1 once, T2 three attempts

  failOnce = false;
  const r = await runWorkflow({ run_id: first.run_id, repo }, host);
  assert.equal(r.status, "done");
  const implAfter = calls.slice(5).filter((c) => c.kind === "implement");
  assert.deepEqual(implAfter.map((c) => c.prompt.match(/Your task: (\S+)/)[1]), ["T2"]);
});

test("retry prompt tells the subagent to continue from existing changes", async () => {
  let n = 0;
  const { host, calls } = fakeHost({ fail: (kind) => kind === "implement" && n++ === 0 });
  await runWorkflow({ task: "t", repo, auto_approve: true }, host);
  const impl = calls.filter((c) => c.kind === "implement");
  assert.doesNotMatch(impl[0].prompt, /retry/);
  assert.match(impl[1].prompt, /retry 2/);
});

test("unparseable review output ends as done_with_issues, not done", async () => {
  const { host } = fakeHost({ reviews: ["Looks mostly fine to me, a few thoughts."] });
  const r = await runWorkflow({ task: "t", repo, auto_approve: true }, host);
  assert.equal(r.status, "done_with_issues");
  assert.match(r.summary.review_stop_reason, /could not be parsed/);
});

test("stops fixing when a cycle makes no progress", async () => {
  const same = [{ severity: "CRITICAL", summary: "still broken" }];
  const { host, calls } = fakeHost({ reviews: [same] });
  const r = await runWorkflow({ task: "t", repo, auto_approve: true, max_fix_cycles: 5 }, host);
  assert.equal(r.status, "done_with_issues");
  assert.equal(calls.filter((c) => c.kind === "fix").length, 1);
  assert.match(r.summary.review_stop_reason, /did not reduce/);
});

test("failing tests mean done_with_issues", async () => {
  const { host } = fakeHost({ verify: { tests: "fail", build: "pass", failures: ["a.test.js"] } });
  const r = await runWorkflow({ task: "t", repo, auto_approve: true }, host);
  assert.equal(r.status, "done_with_issues");
});

test("large diffs are reviewed in batches", async () => {
  const tasks = Array.from({ length: 5 }, (_, i) => ({ id: `T${i + 1}`, title: `t${i}`, files: [`src/t${i}.js`] }));
  const { host, calls } = fakeHost({ tasks });
  await runWorkflow({ task: "t", repo, auto_approve: true, review_batch_size: 2 }, host);
  const reviews = calls.filter((c) => c.kind === "review");
  assert.equal(reviews.length, 3);
  assert.match(reviews[0].prompt, /batch 1 of 3/);
});

test("TODO.md is a live checklist with exact file paths, ticked as tasks complete", async () => {
  const { host } = fakeHost();
  const first = await runWorkflow({ task: "add things", repo }, host);
  const todo = path.join(repo, first.run_dir, "TODO.md");
  assert.ok(fs.existsSync(todo));
  const before = fs.readFileSync(todo, "utf8");
  assert.match(before, /- \[ \] T1: add a — files: src\/T1\.js/);
  assert.match(before, /- \[ \] T2: add b — files: src\/T2\.js/);
  const r = await runWorkflow({ run_id: first.run_id, repo }, host);
  assert.equal(r.status, "done");
  const after = fs.readFileSync(todo, "utf8");
  assert.match(after, /- \[x\] T1/);
  assert.match(after, /- \[x\] T2/);
});

test("tasks without exact file paths get one correction, then a coarse checklist and a warning", async () => {
  const { host, calls } = fakeHost({ tasks: [{ id: "T1", title: "do it" }] });
  const r = await runWorkflow({ task: "t", repo, auto_approve: true }, host);
  const plans = calls.filter((c) => c.kind === "plan");
  assert.equal(plans.length, 2);
  assert.match(plans[1].prompt, /rejected/);
  assert.match(plans[1].prompt, /"files"/);
  assert.equal(r.summary.tasks_done, "1/1");
  assert.ok(r.summary.warnings.some((w) => /file paths/.test(w)));
});
