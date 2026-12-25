// Review findings: parsing, counting and scoring.
// Reviewers are asked to write JSON; the text fallbacks only exist so a
// reviewer that ignores the format is still understood (or flagged).

export const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
const WEIGHTS = { CRITICAL: 10, HIGH: 5, MEDIUM: 2, LOW: 1 };
const ALIASES = { BLOCKER: "CRITICAL", MAJOR: "HIGH", MODERATE: "MEDIUM", MINOR: "LOW", NIT: "LOW", INFO: "LOW" };

export function normalizeSeverity(value) {
  const s = String(value ?? "").trim().toUpperCase();
  if (SEVERITIES.includes(s)) return s;
  return ALIASES[s] ?? "MEDIUM";
}

function normalize(list) {
  return list
    .filter((f) => f && (f.summary || f.text || f.description))
    .map((f, i) => ({
      id: String(f.id ?? `F${i + 1}`),
      severity: normalizeSeverity(f.severity),
      file: f.file ?? null,
      line: f.line ?? null,
      summary: String(f.summary ?? f.text ?? f.description).trim(),
    }));
}

function fromJson(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.findings)) return value.findings;
  return null;
}

/**
 * Parse findings from a reviewer's output (JSON file contents or reply text).
 * Returns { findings, parsed }. parsed=false means the output could not be
 * understood: callers must NOT treat that as "no findings".
 */
export function parseFindings(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { findings: [], parsed: false };

  const candidates = [raw];
  for (const m of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(m[1]);
  for (const c of candidates) {
    try {
      const list = fromJson(JSON.parse(c));
      if (list) return { findings: normalize(list), parsed: true };
    } catch {
      /* try next */
    }
  }

  // Text fallback: "- **[HIGH]** src/a.js:12 - summary", "CRITICAL: summary", ...
  const re = /^\s*(?:[-*\d.]+\s*)?(?:\*\*)?\[?(CRITICAL|HIGH|MEDIUM|LOW|BLOCKER|MAJOR|MINOR)\]?(?:\*\*)?\s*[:\-–]?\s*(.+)$/i;
  const findings = [];
  for (const line of raw.split("\n")) {
    const m = line.match(re);
    if (m) findings.push({ severity: m[1], summary: m[2].replace(/\*\*/g, "") });
  }
  if (findings.length) return { findings: normalize(findings), parsed: true };

  // An explicit "nothing found" counts as parsed and clean.
  if (/\bno (?:issues|findings|problems)\b/i.test(raw)) return { findings: [], parsed: true };
  return { findings: [], parsed: false };
}

export function countBySeverity(findings) {
  const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const f of findings) counts[normalizeSeverity(f.severity)]++;
  return counts;
}

export function score(findings) {
  return findings.reduce((sum, f) => sum + WEIGHTS[normalizeSeverity(f.severity)], 0);
}

/** Findings at or above a severity level, e.g. atOrAbove(f, "HIGH") -> CRITICAL + HIGH. */
export function atOrAbove(findings, level) {
  const cutoff = SEVERITIES.indexOf(normalizeSeverity(level));
  return findings.filter((f) => SEVERITIES.indexOf(normalizeSeverity(f.severity)) <= cutoff);
}

export function renumber(findings) {
  return findings.map((f, i) => ({ ...f, id: `F${i + 1}` }));
}
