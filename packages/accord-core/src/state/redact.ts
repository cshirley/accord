export interface RedactResult {
  value: string;
  redactions: number;
}

const MASK = "[REDACTED]";
const SENSITIVE_NAME = "SECRET|TOKEN|KEY|PASSWORD|CREDENTIAL|PRIVATE";
const SENSITIVE_NAME_RE = new RegExp(SENSITIVE_NAME, "i");
const MIN_ENV_VALUE_LENGTH = 8;

const ASSIGNMENT_RE = new RegExp(
  `\\b([A-Za-z0-9_]*(?:${SENSITIVE_NAME})[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\\s"']+)`,
  "g",
);
const BEARER_RE = /\bBearer\s+([A-Za-z0-9._~+/=-]{8,})/g;
const TOKEN_RES: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
];
const HOME_RE = /\/(Users|home)\/([A-Za-z0-9._-]+)\//g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sensitiveEnvValues(): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      value.length >= MIN_ENV_VALUE_LENGTH &&
      SENSITIVE_NAME_RE.test(name)
    ) {
      values.add(value);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/**
 * Key names that usually hold a credential, in any case and with `_`, `-` or `.` around them.
 * Bounded and anchored at a name start: an unbounded `[\w.-]*` backtracks quadratically on long
 * runs of word characters (a 256 KiB minified line took minutes).
 */
const GATE_KEY =
  "(?<![\\w.-])[\\w.-]{0,40}(?:passw(?:or)?d|passwd|pwd|secret|token|api[_.-]?key|access[_.-]?key|private[_.-]?key|credential)[\\w.-]{0,40}";
/** A literal that mixes letters and digits: `hunter2-stg` yes, `"Bearer"` or `"string"` no. */
const GATE_VALUE_LOOKS_SECRET = "(?=[^\\s\"']*[0-9])(?=[^\\s\"']*[A-Za-z])";

/**
 * Review gate only (not used for redaction, where over-masking hurts): secret shapes that the
 * redaction patterns above don't cover. Over-matching here costs a file listed as excluded.
 */
const GATE_RES: RegExp[] = [
  // `key = "literal"`, `key: 'literal'`, `"key": "literal"`: a quoted literal of 6+ chars with
  // no spaces and no `$` (a `"$VAR"` reference is not a secret).
  new RegExp(
    `["']?${GATE_KEY}["']?\\s*[:=]\\s*["']${GATE_VALUE_LOOKS_SECRET}[^"'\\s$]{6,}["']`,
    "i",
  ),
  // `key=value` / `key: value` unquoted, up to the end of the line (config files, .properties,
  // INI). Dots and brackets are left out so `token: process.env.TOKEN` and calls don't match.
  new RegExp(
    `^\\s*${GATE_KEY}\\s*[:=]\\s*${GATE_VALUE_LOOKS_SECRET}[^\\s"'$#{}()<>;,.\\[\\]]{6,}\\s*$`,
    "im",
  ),
  // URL credentials (`postgres://app:s3cret@db`). Scheme length bounded, as for GATE_KEY.
  /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@'"]{1,256}:[^\s/@'"]{3,256}@/i,
  /-----BEGIN (?:PGP |OPENSSH |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/,
];

/**
 * True when `text` holds anything {@link redactText} would mask (a private key, a known token
 * format, a Bearer token, a `NAME=value` assignment with a sensitive name, the value of a
 * sensitive environment variable) or a wider set of secret shapes: lower-case and `key: value`
 * forms, URL credentials, PGP keys and more token formats. Keeps such files out of review diffs.
 */
export function containsSecret(text: string): boolean {
  // Fresh copies: the shared `g` regexes keep `lastIndex` between calls.
  const assignments = new RegExp(ASSIGNMENT_RE.source, ASSIGNMENT_RE.flags);
  for (const match of text.matchAll(assignments)) {
    const raw = match[2] ?? "";
    const inner = /^["']/.test(raw) ? raw.slice(1, -1) : raw;
    // Same skips as redactText, plus `$VAR` / `${VAR}` references, which hold no value.
    if (inner !== "" && !inner.startsWith("[REDACTED") && !inner.startsWith("$")) {
      return true;
    }
  }
  const detectors = [BEARER_RE, ...TOKEN_RES].map(
    (re) => new RegExp(re.source, re.flags.replace("g", "")),
  );
  if ([...detectors, ...GATE_RES].some((re) => re.test(text))) {
    return true;
  }
  return sensitiveEnvValues().some((value) => text.includes(value));
}

/** Pure text redactor shared by every writer of content that enters git history. */
export function redactText(text: string): RedactResult {
  let redactions = 0;
  let value = text;

  value = value.replace(ASSIGNMENT_RE, (whole, name: string, raw: string) => {
    const quote = raw.startsWith('"') || raw.startsWith("'") ? raw[0] : "";
    const inner = quote ? raw.slice(1, -1) : raw;
    if (inner === "" || inner.startsWith("[REDACTED")) return whole;
    redactions += 1;
    return `${name}=${quote}${MASK}${quote}`;
  });

  value = value.replace(BEARER_RE, (whole, token: string) => {
    if (token.startsWith("[REDACTED")) return whole;
    redactions += 1;
    return `Bearer ${MASK}`;
  });

  for (const tokenRe of TOKEN_RES) {
    value = value.replace(tokenRe, () => {
      redactions += 1;
      return MASK;
    });
  }

  for (const secret of sensitiveEnvValues()) {
    value = value.replace(new RegExp(escapeRegExp(secret), "g"), () => {
      redactions += 1;
      return MASK;
    });
  }

  value = value.replace(HOME_RE, (_whole, root: string) => {
    redactions += 1;
    return `/${root}/${MASK}/`;
  });

  return { value, redactions };
}

export interface RedactTaskFileResult {
  value: Record<string, unknown>;
  redactions: number;
}

const DROPPED_KEY_RE = /prompt|transcript|raw_(?:return_)?packet/i;
const TRUNCATION_MARKER = "\n[truncated]";

function redactNode(node: unknown, counter: { count: number }): unknown {
  if (typeof node === "string") {
    const result = redactText(node);
    counter.count += result.redactions;
    return result.value;
  }
  if (Array.isArray(node)) return node.map((item) => redactNode(item, counter));
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (DROPPED_KEY_RE.test(key)) {
        counter.count += 1;
        continue;
      }
      out[key] = redactNode(child, counter);
    }
    return out;
  }
  return node;
}

/** Drops prompt/transcript fields and raw packets; redacts every remaining string. */
export function redactTaskFile(task: Record<string, unknown>): RedactTaskFileResult {
  const counter = { count: 0 };
  const value = redactNode(task, counter) as Record<string, unknown>;
  return { value, redactions: counter.count };
}

/** Truncates text above maxBytes (UTF-8) and appends a marker. */
export function capBytes(text: string, maxBytes: number): RedactResult {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { value: text, redactions: 0 };
  const marker = Buffer.from(TRUNCATION_MARKER, "utf8");
  const trimEnd = (buf: Buffer): string =>
    Buffer.from(buf)
      .toString("utf8")
      .replace(/\uFFFD+$/, "");
  if (maxBytes <= marker.length) {
    return { value: trimEnd(marker.subarray(0, Math.max(0, maxBytes))), redactions: 0 };
  }
  const head = trimEnd(bytes.subarray(0, maxBytes - marker.length));
  return { value: head + TRUNCATION_MARKER, redactions: 0 };
}
