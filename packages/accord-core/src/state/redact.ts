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
const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const TOKEN_SHAPE_RES: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{36,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
];
const TOKEN_RES: RegExp[] = [PRIVATE_KEY_BLOCK_RE, ...TOKEN_SHAPE_RES];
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

const SENSITIVE_WORDS =
  "passw(?:or)?d|passwd|pwd|secret|token|api[_.-]?key|access[_.-]?key|private[_.-]?key|credentials?";

/**
 * Key containing a sensitive word anywhere (`db_password`, `apiKeyValue`), in any case.
 * Bounded and anchored at a name start: an unbounded `[\w.-]*` backtracks quadratically on long
 * runs of word characters.
 */
const GATE_KEY = `(?<![\\w.-])[\\w.-]{0,40}(?:${SENSITIVE_WORDS})[\\w.-]{0,40}`;
/** Key ending in a sensitive word (`password`, `client_secret`, `accessToken`; not `tokenUrl`). */
const GATE_KEY_END = `(?<![\\w.-])[\\w.-]{0,40}(?:${SENSITIVE_WORDS})`;
/** Same-line separator. `[ \t]`, never `\s`: `\s` spans lines and backtracks over blank runs. */
const GATE_SEP = "[ \\t]*[:=][ \\t]*";
/** A value that mixes letters and digits (`hunter2-stg`), checked within 512 chars. */
const GATE_MIXED = "(?=[^\\s\"']{0,512}?[0-9])(?=[^\\s\"']{0,512}?[A-Za-z])";
/** Not a URL, path or `$VAR` reference (URL credentials have their own pattern). */
const GATE_NOT_REF = "(?![a-z][a-z0-9+.-]{0,30}:\\/\\/|[./~$])";
/** Not a type or keyword (`password: string`, `{"token": "String"}`), in either case. */
const GATE_NOT_TYPE = `(?!(?:${[
  "string",
  "number",
  "boolean",
  "bigint",
  "object",
  "unknown",
  "undefined",
  "null",
  "none",
  "nil",
  "true",
  "false",
  "optional",
  "required",
]
  .map((word) => `[${word[0]}${word[0].toUpperCase()}]${word.slice(1)}`)
  .join("|")})\\b)`;
/** Upper-case env-style key (`DB_PASSWORD`), as used in compose files and `.env`. */
const GATE_ENV_KEY =
  "[A-Z0-9_]{0,40}(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?)[A-Z0-9_]{0,40}";

/**
 * Review gate only (not used for redaction, where over-masking hurts): secret shapes that the
 * redaction patterns above don't cover. Over-matching costs a file listed as excluded; a value
 * with no digit is only taken where the context says it is not code. Known miss: a lower-case
 * `key: value` with a digit-free value (`db_password: sunshine`) reads the same as a TypeScript
 * field, so it is left to the name check. Every quantifier is bounded, so a 256 KiB file scans in
 * linear time.
 */
const GATE_RES: RegExp[] = [
  // Quoted literal mixing letters and digits: `key = "hunter2-stg"`, `"apiKey": "AIza..."`.
  new RegExp(
    `${GATE_KEY}["']?${GATE_SEP}["']${GATE_NOT_REF}${GATE_MIXED}[^"'\\s$]{6,512}["']`,
    "i",
  ),
  // Quoted literal of 8+ chars for a key that ends in the sensitive word:
  // `password = "correcthorsebattery"` (not `tokenType = "Bearer"`).
  new RegExp(
    `${GATE_KEY_END}["']?${GATE_SEP}["']${GATE_NOT_REF}${GATE_NOT_TYPE}[^"'\\s$]{8,512}["']`,
    "i",
  ),
  // Unquoted `key = value` / `key: value` filling the line, value mixing letters and digits
  // (YAML, INI). Dots and brackets are left out so `token: process.env.TOKEN` doesn't match.
  new RegExp(
    `^[ \\t]*(?:-[ \\t]+)?${GATE_KEY}${GATE_SEP}${GATE_NOT_REF}${GATE_MIXED}[^\\s"'$#{}()<>;,.\\[\\]]{6,512}[ \\t]*$`,
    "im",
  ),
  // `key=value` with no spaces, ending at whitespace (`.properties`, `.env`, `--password=`):
  // `db_password=sunshine`. Code writes `password=pw)` or `password=pw,`, which don't end there.
  new RegExp(
    `${GATE_KEY}=${GATE_NOT_REF}${GATE_NOT_TYPE}[^\\s"'$#{}()<>;,\\[\\]=]{6,512}(?=\\s|$)`,
    "i",
  ),
  // Upper-case env key with a colon (compose `environment:`): `DB_PASSWORD: sunshine`.
  new RegExp(
    `^[ \\t]*(?:-[ \\t]+)?${GATE_ENV_KEY}[ \\t]*:[ \\t]+["']?${GATE_NOT_REF}${GATE_NOT_TYPE}[^\\s"'#{}()<>;,\\[\\]]{6,512}["']?[ \\t]*$`,
    "m",
  ),
  // Keyword then a quoted literal: SQL `PASSWORD 'x'` / `IDENTIFIED BY 'x'`, Gradle
  // `storePassword 'x'`.
  new RegExp(
    `(?<![\\w.-])(?:[\\w.-]{0,40}passw(?:or)?d|identified[ \\t]+by)[ \\t]+["']${GATE_NOT_REF}[^"'\\s$]{6,512}["']`,
    "i",
  ),
  // URL credentials (`postgres://app:s3cret@db`). Scheme length bounded, as for GATE_KEY.
  /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@'"]{1,256}:[^\s/@'"]{3,256}@/i,
  // Any private key header (RSA, EC, OPENSSH, ENCRYPTED, PGP ... BLOCK): the header alone is
  // enough, and it avoids scanning for an END line.
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  // JWT. Starts only where a base64url run starts, so `-eyJ-eyJ...` can't restart at each `eyJ`.
  /(?<![\w-])eyJ[\w-]{8,4096}\.eyJ[\w-]{8,4096}\.[\w-]{8,4096}/,
];

/**
 * ASSIGNMENT_RE with bounded runs, for the gate: the unbounded name runs backtrack quadratically
 * over a long run of name characters (`KEY` x 87k took seconds).
 */
const GATE_ASSIGNMENT_RE = new RegExp(
  `(?<![A-Za-z0-9_])[A-Za-z0-9_]{0,64}(?:${SENSITIVE_NAME})[A-Za-z0-9_]{0,64}=("[^"]{0,4096}"|'[^']{0,4096}'|[^\\s"']{1,4096})`,
  "g",
);

/**
 * True when `text` holds anything {@link redactText} would mask (a private key, a known token
 * format, a Bearer token, a `NAME=value` assignment with a sensitive name, the value of a
 * sensitive environment variable) or a wider set of secret shapes: lower-case, `key: value`, SQL
 * and Gradle forms, URL credentials, PGP keys and more token formats. Keeps such files out of
 * review diffs.
 */
export function containsSecret(text: string): boolean {
  // Fresh copy: a shared `g` regex keeps `lastIndex` between calls.
  for (const match of text.matchAll(new RegExp(GATE_ASSIGNMENT_RE.source, "g"))) {
    const raw = match[1] ?? "";
    const inner = /^["']/.test(raw) ? raw.slice(1, -1) : raw;
    // Same skips as redactText, plus `$VAR` / `${VAR}` references, which hold no value.
    if (inner !== "" && !inner.startsWith("[REDACTED") && !inner.startsWith("$")) {
      return true;
    }
  }
  // The private-key block pattern is left out: GATE_RES matches the header alone.
  const detectors = [BEARER_RE, ...TOKEN_SHAPE_RES].map(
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
