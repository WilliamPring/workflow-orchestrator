import { test } from "node:test";
import assert from "node:assert/strict";
import { atOrAbove, countBySeverity, normalizeSeverity, parseFindings, score } from "../src/findings.js";

test("parses the JSON object reviewers are asked to write", () => {
  const r = parseFindings(JSON.stringify({ findings: [{ severity: "high", file: "a.js", line: 3, summary: "off by one" }] }));
  assert.equal(r.parsed, true);
  assert.deepEqual(r.findings, [{ id: "F1", severity: "HIGH", file: "a.js", line: 3, summary: "off by one" }]);
});

test("parses a bare JSON array and a fenced JSON block inside prose", () => {
  assert.equal(parseFindings('[{"severity":"LOW","summary":"x"}]').findings[0].severity, "LOW");
  const r = parseFindings('Here you go:\n```json\n{"findings":[{"severity":"CRITICAL","summary":"sql injection"}]}\n```\n');
  assert.equal(r.findings[0].severity, "CRITICAL");
});

test("text fallback reads the severity, not the text after it (old bug)", () => {
  const r = parseFindings("- **[HIGH]** src/a.js:12 - null deref\nCRITICAL: token logged\nsome prose\n3. MINOR - naming");
  assert.deepEqual(r.findings.map((f) => f.severity), ["HIGH", "CRITICAL", "LOW"]);
  assert.equal(r.findings[1].summary, "token logged");
});

test("unreadable output is parsed=false, never silently clean", () => {
  assert.deepEqual(parseFindings("I looked at it and have some thoughts."), { findings: [], parsed: false });
  assert.deepEqual(parseFindings(""), { findings: [], parsed: false });
  assert.deepEqual(parseFindings("No issues found."), { findings: [], parsed: true });
});

test("severity helpers", () => {
  assert.equal(normalizeSeverity("major"), "HIGH");
  assert.equal(normalizeSeverity("weird"), "MEDIUM");
  const fs = [{ severity: "CRITICAL" }, { severity: "HIGH" }, { severity: "MEDIUM" }, { severity: "LOW" }];
  assert.equal(score(fs), 18);
  assert.equal(atOrAbove(fs, "HIGH").length, 2);
  assert.equal(atOrAbove(fs, "LOW").length, 4);
  assert.deepEqual(countBySeverity(fs), { CRITICAL: 1, HIGH: 1, MEDIUM: 1, LOW: 1 });
});
