// token-model v2: corrected copy of bench/token-model.mjs (independent review).
// Changes vs v1 (see report):
//  C1 generated tokens split into per-turn overhead (tool-call JSON) + irreducible artifact
//     (code, plan doc, findings JSON). Cutting turns removes overhead turns only.
//  C2 review file count: v1 counted CONTEXT_RULES bullets as files (14 instead of 10).
//  C3 KV regimes rewritten per invocation:
//     cached   : llama.cpp longest-common-prefix reuse. Templates that strip earlier <think>
//                only cost a re-prefill of the previous assistant message (divergence point is
//                the most recent assistant turn; older ones were already stripped last time).
//     noreuse  : every invocation reprocesses its whole prompt (SWA/hybrid model without usable
//                checkpoints, or a harness that mutates the system prompt each turn).
//     "sent"   : sum of usage.prompt_tokens (what a harness token counter shows; includes cached).
//  C4 consistent invocation count: turns tool turns + 1 final reply in every regime.
//  C5 prefill/gen speed falls with context depth (affects long baseline calls more).
//  C6 per-tool-turn latency (tool execution + HTTP) added to wall time for both designs.
//  C7 max context per call reported against a 16 GB-card context budget.
//  C8 first-run variants for "review on implement model" and extra levers.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runWorkflow } from "../src/workflow.js";

const tok = (s) => Math.ceil(String(s).length / 4);
const SCENARIO = { tasks: 4, filesPerTask: 2.5, fixFindings: [4, 1] };

async function measureEngine() {
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "wf-bench-"));
  git(repo, "init", "-q"); git(repo, "config", "user.email", "b@x"); git(repo, "config", "user.name", "b");
  fs.writeFileSync(path.join(repo, "README.md"), "# demo\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "init");
  const reviews = [
    [{ severity: "CRITICAL", summary: "a" }, { severity: "HIGH", summary: "b" }, { severity: "HIGH", summary: "c" }, { severity: "HIGH", summary: "d" }, { severity: "MEDIUM", summary: "e" }],
    [{ severity: "HIGH", summary: "b2" }], [],
  ];
  const calls = [];
  const host = {
    cwd: repo, retryDelayMs: 0, progress: () => {},
    async subagent(prompt, opts) {
      const kind = /planning/.test(prompt) ? "plan" : /implementing ONE/.test(prompt) ? "implement" : /reviewing/.test(prompt) ? "review" : /fixing/.test(prompt) ? "fix" : "verify";
      // C2: count only the file list, not the CONTEXT_RULES bullets.
      const files = kind === "review" ? (prompt.split("Review only these files")[1].split("\n\n")[0].match(/^- /gm) || []).length : 0;
      calls.push({ kind, model: opts.model, promptTokens: tok(prompt), files });
      if (kind === "plan") {
        fs.writeFileSync(prompt.match(/1\. (\S+): the plan/)[1], "# plan\n");
        fs.writeFileSync(prompt.match(/2\. (\S+): JSON/)[1], JSON.stringify(Array.from({ length: SCENARIO.tasks }, (_, i) => ({ id: `T${i + 1}`, title: `t${i + 1}` }))));
      } else if (kind === "implement") {
        const id = prompt.match(/Your task: (\S+)/)[1];
        fs.mkdirSync(path.join(repo, "src"), { recursive: true });
        const n = id === "T1" || id === "T3" ? 3 : 2;
        for (let i = 0; i < n; i++) fs.writeFileSync(path.join(repo, "src", `${id}-${i}.js`), "x\n");
      } else if (kind === "review") {
        fs.writeFileSync(prompt.match(/Write (\S+) as JSON/)[1], JSON.stringify({ findings: reviews.shift() ?? [] }));
      } else if (kind === "verify") {
        fs.writeFileSync(prompt.match(/Write (\S+) as JSON/)[1], JSON.stringify({ tests: "pass", build: "pass", lint: "none", failures: [] }));
      }
      return "ok";
    },
  };
  const first = await runWorkflow({ task: "add a feature with acceptance criteria ".repeat(8) }, host);
  const second = await runWorkflow({ run_id: first.run_id }, host);
  fs.rmSync(repo, { recursive: true, force: true });
  return { calls, status: second.status };
}

// ---------------------------------------------------------------- cost model
const RATES = { prefill: 1200, gen: 60, switchSec: 15, toolSec: 2, depthPrefill: 32000, depthGen: 48000, verifyJsSec: 0 };
const CTX_BUDGET = 32768; // realistic per-slot context for a 14B-class model + KV on 16 GB
const STRIP_THINK = true; // reasoner template drops earlier <think> from history

// One agent call, simulated invocation by invocation.
// s: { S, P, turns, out, call, artifact, think, reply }
function agentCall(s, regime, prefixHot) {
  const { S, P, turns, out, call, artifact, think, reply = 120 } = s;
  const genTurn = call + artifact / turns; // C1: artifact is fixed, spread over however many turns remain
  let hist = 0, processed = 0, sent = 0, gen = 0, sec = 0, maxCtx = 0;
  for (let k = 0; k <= turns; k++) {
    const prompt = S + P + hist;
    let pp;
    if (regime === "noreuse") pp = prompt;
    else if (k === 0) pp = (prefixHot ? 0 : S) + P;
    else pp = out + (STRIP_THINK && think ? genTurn : 0); // stripped previous assistant turn re-prefilled
    const g = k < turns ? genTurn + think : reply;
    processed += pp; sent += prompt; gen += g;
    sec += pp / (RATES.prefill / (1 + prompt / RATES.depthPrefill)) + g / (RATES.gen / (1 + prompt / RATES.depthGen)) + (k < turns ? RATES.toolSec : 0);
    maxCtx = Math.max(maxCtx, prompt + g);
    if (k < turns) hist += genTurn + (STRIP_THINK ? 0 : think) + out;
  }
  return { processed, sent, gen, sec, maxCtx };
}
function oneShot({ input, output, think = 0 }) {
  const g = output + think;
  return { processed: input, sent: input, gen: g, sec: input / (RATES.prefill / (1 + input / RATES.depthPrefill)) + g / (RATES.gen / (1 + input / RATES.depthGen)), maxCtx: input + g };
}

const PARAMS = {
  low: { S: 4000, think: 300, fileTok: 800, diffPerFile: 600,
    plan: { turns: 15, out: 700 }, implement: { turns: 10, out: 500 }, review: { turns: 8, out: 800 }, fix: { turns: 8, out: 500 }, verify: { turns: 4, out: 1200 } },
  mid: { S: 8000, think: 600, fileTok: 1500, diffPerFile: 1200,
    plan: { turns: 25, out: 1000 }, implement: { turns: 15, out: 800 }, review: { turns: 12, out: 1200 }, fix: { turns: 12, out: 800 }, verify: { turns: 6, out: 2500 } },
  high: { S: 12000, think: 1000, fileTok: 2500, diffPerFile: 2000,
    plan: { turns: 40, out: 1500 }, implement: { turns: 25, out: 1200 }, review: { turns: 20, out: 1600 }, fix: { turns: 18, out: 1200 }, verify: { turns: 10, out: 5000 } },
};
// v1 GEN_PER_TURN kept as the baseline total, now decomposed: call overhead + artifact.
const GEN_PER_TURN = { plan: 120, implement: 300, review: 120, fix: 250, verify: 80 };
const CALL_TOK = { plan: 60, implement: 80, review: 80, fix: 80, verify: 60 };
const artifactOf = (kind, p) => p[kind].turns * (GEN_PER_TURN[kind] - CALL_TOK[kind]);
const THINKS = { plan: true, review: true, verify: true, implement: false, fix: false };

function costRun(steps, regime, { oneShotEvicts = false } = {}) {
  const phases = {};
  let processed = 0, sent = 0, gen = 0, sec = 0, switches = 0, last = null, maxCtx = {}, evicted = false;
  for (const s of steps) {
    if (s.model && last && s.model !== last) { switches++; sec += RATES.switchSec; evicted = false; }
    const prefixHot = s.model === last && !evicted;
    if (s.model) last = s.model;
    const c = s.zero ? { processed: 0, sent: 0, gen: 0, sec: s.sec ?? 0, maxCtx: 0 } : s.oneShot ? oneShot(s) : agentCall(s, regime, prefixHot);
    if (s.oneShot) evicted = oneShotEvicts; else if (!s.zero) evicted = false;
    processed += c.processed; sent += c.sent; gen += c.gen; sec += c.sec;
    maxCtx[s.phase] = Math.max(maxCtx[s.phase] ?? 0, c.maxCtx);
    const p = (phases[s.phase] ??= { processed: 0, gen: 0, calls: 0 });
    p.processed += c.processed; p.gen += c.gen; p.calls += s.zero ? 0 : 1;
  }
  return { processed, sent, gen, sec, switches, phases, maxCtx };
}

function baselineSteps(calls, p) {
  return calls.map((c) => ({ phase: c.kind, model: c.model, S: p.S, P: c.promptTokens, turns: p[c.kind].turns, out: p[c.kind].out,
    call: CALL_TOK[c.kind], artifact: artifactOf(c.kind, p), think: THINKS[c.kind] ? p.think : 0 }));
}

// Same structural changes and turn fractions as v1; only the accounting is corrected.
function optimizedSteps(calls, p, o = {}) {
  const { repoMap = false, pessimistic = false, reviewOnImpl = false, reviewThink = 1500, singleModel = false, noThink = false, sScale = 1, outScale = 1 } = o;
  const F = pessimistic ? { impl: 0.75, fix: 0.7, map: 0.75, refiles: 5 } : { impl: 0.45, fix: 0.4, map: 0.5, refiles: 3 };
  const IM = calls.find((c) => c.kind === "implement").model;
  const PM = singleModel ? IM : calls.find((c) => c.kind === "plan").model;
  const RM = reviewOnImpl || singleModel ? IM : PM;
  const S = Math.round(p.S * sScale), th = noThink ? 0 : p.think;
  const out = (k) => Math.round(p[k].out * outScale);
  const profile = 500, steps = [];
  const plan = calls.find((c) => c.kind === "plan");
  steps.push({ phase: "plan", model: PM, S, P: plan.promptTokens + (repoMap ? 2000 : 0), turns: repoMap ? Math.ceil(p.plan.turns * F.map) : p.plan.turns,
    out: out("plan"), call: CALL_TOK.plan, artifact: artifactOf("plan", p) + profile /* first run writes the profile */, think: th });
  for (const c of calls.filter((x) => x.kind === "implement"))
    steps.push({ phase: "implement", model: IM, S, P: c.promptTokens + profile + Math.round(SCENARIO.filesPerTask * p.fileTok),
      turns: Math.max(4, Math.ceil(p.implement.turns * F.impl)), out: out("implement"), call: CALL_TOK.implement, artifact: artifactOf("implement", p), think: 0 });
  const reviews = calls.filter((x) => x.kind === "review");
  const fixes = calls.filter((x) => x.kind === "fix");
  const loop = [];
  reviews.forEach((r, i) => {
    const files = i === 0 ? r.files : Math.min(r.files, F.refiles);
    loop.push({ phase: "review", model: RM, oneShot: true, input: (pessimistic ? S : 0) + 350 + 600 + files * p.diffPerFile + (i ? 300 : 0), output: 400,
      think: RM === IM || noThink ? 0 : reviewThink });
    const c = fixes[i];
    if (c) loop.push({ phase: "fix", model: IM, S, P: c.promptTokens + SCENARIO.fixFindings[i] * 400, turns: Math.max(3, Math.ceil(p.fix.turns * F.fix)),
      out: out("fix"), call: CALL_TOK.fix, artifact: artifactOf("fix", p), think: 0 });
  });
  return [...steps, ...loop, { phase: "verify", zero: true, sec: RATES.verifyJsSec }];
}

// ---------------------------------------------------------------- report
const { calls, status } = await measureEngine();
const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const pct = (a, b) => `${Math.round((1 - b / a) * 100)}%`.padStart(4);
console.log(`engine: ${status}; ${calls.map((c) => c.kind).join(" > ")}; review files per call: ${calls.filter((c) => c.kind === "review").map((c) => c.files).join(",")}\n`);

const VARIANTS = (p) => [
  ["pessimistic, 1st run", optimizedSteps(calls, p, { pessimistic: true })],
  ["optimized, 1st run", optimizedSteps(calls, p)],
  ["  + review think 3000", optimizedSteps(calls, p, { reviewThink: 3000 })],
  ["  + repo map", optimizedSteps(calls, p, { repoMap: true })],
  ["  + repo map + rev@impl", optimizedSteps(calls, p, { repoMap: true, reviewOnImpl: true })],
  ["L: 1 model, no think", optimizedSteps(calls, p, { repoMap: true, singleModel: true, noThink: true })],
  ["L: + S/2, tool out x0.6", optimizedSteps(calls, p, { repoMap: true, singleModel: true, noThink: true, sScale: 0.5, outScale: 0.6 })],
  ["L: think kept, S/2,out.6", optimizedSteps(calls, p, { repoMap: true, reviewOnImpl: true, sScale: 0.5, outScale: 0.6 })],
];
for (const regime of ["cached", "noreuse"]) {
  console.log(`=== ${regime} === (processed = prefill actually computed = /metrics prompt_tokens_total; sent = sum usage.prompt_tokens)`);
  for (const [name, p] of Object.entries(PARAMS)) {
    const b = costRun(baselineSteps(calls, p), regime);
    console.log(`${name.padEnd(5)} baseline                 proc ${k(b.processed).padStart(7)} gen ${k(b.gen).padStart(6)} sent ${k(b.sent).padStart(7)} sw ${b.switches} ${(b.sec / 60).toFixed(1).padStart(5)} min  maxctx plan ${k(b.maxCtx.plan)} impl ${k(b.maxCtx.implement)} rev ${k(b.maxCtx.review)}`);
    for (const [label, steps] of VARIANTS(p)) {
      const o = costRun(steps, regime);
      console.log(`      ${label.padEnd(24)} proc ${k(o.processed).padStart(7)} gen ${k(o.gen).padStart(6)} sent ${k(o.sent).padStart(7)} sw ${o.switches} ${(o.sec / 60).toFixed(1).padStart(5)} min | TOTAL(proc+gen) ${pct(b.processed + b.gen, o.processed + o.gen)} gen ${pct(b.gen, o.gen)} sent+gen ${pct(b.sent + b.gen, o.sent + o.gen)} time ${pct(b.sec, o.sec)}`);
    }
  }
  console.log();
}
const p = PARAMS.mid, b = costRun(baselineSteps(calls, p), "cached"), o = costRun(optimizedSteps(calls, p), "cached");
console.log("mid, cached, optimized 1st run, per phase (processed + gen):");
for (const ph of ["plan", "implement", "review", "fix", "verify"]) {
  const x = b.phases[ph] ?? { processed: 0, gen: 0, calls: 0 }, y = o.phases[ph] ?? { processed: 0, gen: 0, calls: 0 };
  console.log(`  ${ph.padEnd(9)} ${k(x.processed + x.gen).padStart(6)} (gen ${k(x.gen)})  ->  ${k(y.processed + y.gen).padStart(6)} (gen ${k(y.gen)})`);
}
const thinkTot = baselineSteps(calls, p).reduce((a, s) => a + s.turns * s.think, 0);
console.log(`mid baseline: thinking tokens ${k(thinkTot)} of ${k(b.gen)} generated; S prefill ${k(7 * p.S)} (7 cold prefixes)`);
