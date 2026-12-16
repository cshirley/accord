import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { containsSecret, redactText } from "../src/state/redact.js";

// Seeds are built at runtime so no full token is ever committed.
const alnum36 = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8".slice(0, 36);
const seeds = {
  github: `${"gh"}p_${"A1b2".repeat(9)}`,
  githubS: `${"gh"}s_${alnum36}`,
  githubO: `${"gh"}o_${alnum36}`,
  githubU: `${"gh"}u_${alnum36}`,
  githubR: `${"gh"}r_${alnum36}`,
  githubPat: `${"github"}_pat_${"Ab1_".repeat(8)}`,
  openai: `${"sk"}-${"Qw3rTy".repeat(6)}`,
  openaiProj: `${"sk"}-proj-${"Ab3_-Xy9Zq".repeat(4)}`,
  anthropic: `${"sk"}-ant-${"Zx9-Yw8_".repeat(4)}`,
  aws: `${"AK"}IA${"ABCDEFGH12345678".slice(0, 16)}`,
  awsSession: `${"AS"}IA${"ZYXWVUTS98765432".slice(0, 16)}`,
  bearer: `${"Zm9v".repeat(8)}.${"YmFy".repeat(4)}`,
  assigned: "hunter2.Hun/ter+2!xyz",
};

const ENV_NAMES = [
  "ASDLC1_TEST_SECRET",
  "ASDLC1_TEST_TOKEN_SHORT",
  "ASDLC1_TEST_COLOR",
  "ASDLC1_TEST_EDGE_PASSWORD",
  "ASDLC1_TEST_MONKEY_NAME",
];
const saved: Record<string, string | undefined> = {};
const ENV_LONG = "envSecretValue-98765";

// The one pinned mask syntax: [REDACTED] with an optional label inside the brackets.
const MASK = String.raw`\[REDACTED[^\]]*\]`;
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}
/** Anchored shape: prefix + one mask + suffix, with the secret removed from the input. */
function shape(prefix: string, suffix = ""): RegExp {
  return new RegExp(`^${escapeRegExp(prefix)}${MASK}${escapeRegExp(suffix)}$`);
}

beforeEach(() => {
  for (const name of ENV_NAMES) saved[name] = process.env[name];
  process.env.ASDLC1_TEST_SECRET = ENV_LONG;
  process.env.ASDLC1_TEST_TOKEN_SHORT = "short12"; // 7 chars: below the 8 minimum
  process.env.ASDLC1_TEST_COLOR = "longcolorvalue"; // long, but the name does not match
  delete process.env.ASDLC1_TEST_EDGE_PASSWORD;
  delete process.env.ASDLC1_TEST_MONKEY_NAME;
});
afterEach(() => {
  for (const name of ENV_NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("ASDLC-1/AC-12 redactText masks secrets and counts them", () => {
  // [label, prefix, secret, suffix]
  const cases: Array<[string, string, string, string]> = [
    ["GitHub ghp token", "token is ", seeds.github, " ok"],
    ["GitHub ghs token", "token is ", seeds.githubS, " ok"],
    ["GitHub gho token", "token is ", seeds.githubO, " ok"],
    ["GitHub ghu token", "token is ", seeds.githubU, " ok"],
    ["GitHub ghr token", "token is ", seeds.githubR, " ok"],
    ["GitHub fine-grained token", "pat ", seeds.githubPat, " end"],
    ["OpenAI-style key", "key ", seeds.openai, " end"],
    ["OpenAI project key", "key ", seeds.openaiProj, " end"],
    ["Anthropic-style key", "key ", seeds.anthropic, " end"],
    ["AWS access key id AKIA", "aws ", seeds.aws, " end"],
    ["AWS session key id ASIA", "aws ", seeds.awsSession, " end"],
    ["Bearer header", "Authorization: Bearer ", seeds.bearer, ""],
    ["KEY=value assignment (PASSWORD)", "DB_PASSWORD=", seeds.assigned, ""],
    ["KEY=value assignment (TOKEN)", "export MY_TOKEN=", seeds.assigned, ""],
    ["KEY=value assignment (PRIVATE)", "SOME_PRIVATE=", seeds.assigned, ""],
    ["KEY=value assignment (CREDENTIAL)", "X_CREDENTIAL=", seeds.assigned, ""],
    ["KEY=value assignment (SECRET)", "APP_SECRET=", seeds.assigned, ""],
    ["KEY=value assignment (KEY)", "API_KEY=", seeds.assigned, ""],
    ["environment variable value", "leaked ", ENV_LONG, " here"],
  ];
  for (const [label, prefix, secret, suffix] of cases) {
    it(`${label} is fully masked, surrounding text kept, counted once`, () => {
      const result = redactText(`${prefix}${secret}${suffix}`);
      expect(result.value).toMatch(shape(prefix, suffix));
      expect(result.redactions).toBe(1);
    });
  }

  it.each([
    ["double-quoted", '"'],
    ["single-quoted", "'"],
  ])("%s KEY=value assignment masks the value, keeps API_KEY, counts once", (_label, quote) => {
    const result = redactText(`API_KEY=${quote}${seeds.assigned}${quote}`);
    expect(result.value).toMatch(
      new RegExp(`^API_KEY=${escapeRegExp(quote)}?${MASK}${escapeRegExp(quote)}?$`),
    );
    for (const fragment of ["hunter2", "Hun/ter", "ter+2", "2!xyz"]) {
      expect(result.value).not.toContain(fragment);
    }
    expect(result.redactions).toBe(1);
  });

  it("masks /Users/<name>/ and /home/<name>/ paths", () => {
    const result = redactText("a /Users/alicesmith/src/x and /home/bobjones/y");
    expect(result.value).not.toContain("alicesmith");
    expect(result.value).not.toContain("bobjones");
    expect(result.value).toContain("/src/x");
    expect(result.value).toContain("/y");
    expect(result.redactions).toBe(2);
  });

  it("counts every occurrence of several distinct secrets", () => {
    const text = [
      seeds.github,
      seeds.aws,
      `Bearer ${seeds.bearer}`,
      `API_KEY=${seeds.assigned}`,
    ].join("\n");
    const result = redactText(text);
    for (const secret of [seeds.github, seeds.aws, seeds.bearer, seeds.assigned]) {
      expect(result.value).not.toContain(secret);
    }
    expect(result.redactions).toBe(4);
  });

  it("masks repeated occurrences of the same value", () => {
    const result = redactText(`${seeds.github} and ${seeds.github}`);
    expect(result.value).toMatch(new RegExp(`^${MASK} and ${MASK}$`));
    expect(result.redactions).toBe(2);
  });

  // F-006: boundaries of the env-value and home-path rules.
  const edgeRows: Array<[string, string | undefined, string, string[], string[]]> = [
    ["env value of exactly 8 chars", "abcd1234", "x abcd1234 y", ["abcd1234"], ["x ", " y"]],
    [
      "env value with regex metacharacters",
      "p(a[s$s.w*o+rd",
      "x p(a[s$s.w*o+rd y",
      ["p(a[s$s.w*o+rd"],
      ["x ", " y"],
    ],
    ["username with a dot", undefined, "/Users/clive.shirley/src/x", ["clive.shirley"], ["/src/x"]],
    ["username with a hyphen", undefined, "/home/first-last2/y", ["first-last2"], ["/y"]],
  ];
  it.each(edgeRows)("%s", (_label, envValue, input, absent, kept) => {
    if (envValue !== undefined) process.env.ASDLC1_TEST_EDGE_PASSWORD = envValue;
    let result: ReturnType<typeof redactText> | undefined;
    expect(() => {
      result = redactText(input);
    }).not.toThrow();
    for (const fragment of absent) expect(result?.value).not.toContain(fragment);
    for (const fragment of kept) expect(result?.value).toContain(fragment);
    expect(result?.redactions).toBe(1);
  });

  it("env name matching is by substring: MONKEY_NAME (contains KEY) is masked", () => {
    process.env.ASDLC1_TEST_MONKEY_NAME = "monkeyvalue99";
    const result = redactText("see monkeyvalue99 here");
    expect(result.value).toMatch(shape("see ", " here"));
    expect(result.redactions).toBe(1);
  });
});

describe("ASDLC-1/AC-12 redactText leaves benign text and short or unrelated env values alone", () => {
  it("benign text is unchanged with zero redactions", () => {
    const text =
      "Run bun test in packages/accord-core. SHELL=/bin/zsh DEBUG=true N=1\nsk-short is not a key; ghp_ alone too.";
    const result = redactText(text);
    expect(result.value).toBe(text);
    expect(result.redactions).toBe(0);
  });

  it("env value shorter than 8 characters is not masked", () => {
    const text = "value short12 appears";
    const result = redactText(text);
    expect(result.value).toBe(text);
    expect(result.redactions).toBe(0);
  });

  it("env value whose name does not match the sensitive pattern is not masked", () => {
    const text = "color longcolorvalue appears";
    const result = redactText(text);
    expect(result.value).toBe(text);
    expect(result.redactions).toBe(0);
  });

  it("common non-secret env values ('1', 'true', '/bin/zsh') are never masked", () => {
    process.env.ASDLC1_TEST_SECRET = "true";
    const text = "flag true count 1 shell /bin/zsh";
    const result = redactText(text);
    expect(result.value).toBe(text);
    expect(result.redactions).toBe(0);
  });
});

describe("ASDLC-1/AC-12 redactText is idempotent", () => {
  it("second pass changes nothing and counts zero", () => {
    const text = [
      seeds.github,
      seeds.openai,
      seeds.anthropic,
      seeds.githubS,
      seeds.openaiProj,
      seeds.awsSession,
      `API_KEY="${seeds.assigned}"`,
      `Authorization: Bearer ${seeds.bearer}`,
      `API_KEY=${seeds.assigned}`,
      `/Users/alicesmith/x`,
      `/home/bobjones/y`,
      ENV_LONG,
    ].join("\n");
    const first = redactText(text);
    expect(first.redactions).toBe(12);
    const second = redactText(first.value);
    expect(second.value).toBe(first.value);
    expect(second.redactions).toBe(0);
  });
});

describe("private key blocks", () => {
  it("redacts a PEM private key block", () => {
    const begin = `-----BEGIN ${"OPENSSH PRIVATE"} KEY-----`;
    const end = `-----END ${"OPENSSH PRIVATE"} KEY-----`;
    const text = `before\n${begin}\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAABG5vbmUAAAAEbm9uZQ\n${end}\nafter`;
    const result = redactText(text);
    expect(result.value).toBe("before\n[REDACTED]\nafter");
    expect(result.redactions).toBe(1);
  });
});

describe("containsSecret (review gate)", () => {
  // Built at runtime so no full token is committed.
  const pem = ["-----BEGIN RSA ", "PRIVATE KEY-----\nabc\n-----END RSA ", "PRIVATE KEY-----"].join(
    "",
  );
  const pgp = ["-----BEGIN PGP ", "PRIVATE KEY BLOCK-----"].join("");
  it.each([
    ["PEM private key", pem],
    ["PGP private key", pgp],
    ["Bearer token", `Authorization: Bearer ${"abcd1234".repeat(2)}`],
    ["sk- token", seeds.openai],
    ["AWS key id", seeds.aws],
    ["github_pat", seeds.githubPat],
    ["ghp token", seeds.github],
    ["NAME=value", "DB_PASSWORD=hunter22"],
    ["lower-case properties", "spring.datasource.password=Pr0dPass"],
    ["yaml key: value", "db_password: hunter2-stg"],
    ["json key", `{ "apiKey": "${"AIza"}${"Sy0123456789".repeat(3)}" }`],
    ["ini with spaces", `aws_secret_access_key = ${"wJalr0".repeat(5)}`],
    ["url credentials", "DATABASE_URL: postgres://app:s3cret@db/app"],
    ["stripe key", `${"sk"}_live_${"a1B2c3D4".repeat(3)}`],
    ["slack token", `${"xo"}xb-${"1234567890".repeat(2)}`],
    ["gitlab token", `${"gl"}pat-${"a1B2c3D4e5".repeat(2)}`],
    ["npm token", `${"np"}m_${"a1B2c3".repeat(6)}`],
    ["jwt", `${"ey"}J${"hbGciOiJI".repeat(2)}.${"ey"}J${"zdWIiOiIx".repeat(2)}.${"c2lnbmF0dXJl"}`],
  ])("flags %s", (_label, text) => {
    expect(containsSecret(text)).toBe(true);
  });

  it.each([
    ["source with token in a name", "export const verify = (token: string) => token.length > 0;"],
    ["call", "tokenizer.split(x)"],
    ["env reference", 'export GITHUB_TOKEN="$GITHUB_TOKEN"'],
    ["env default", "TOKEN=${TOKEN:-}"],
    ["empty value", 'API_TOKEN=""'],
    ["property access", "token: process.env.TOKEN"],
    ["type annotation", "password: string;"],
    ["plain word literal", 'const tokenType = "Bearer";'],
  ])("does not flag %s", (_label, text) => {
    expect(containsSecret(text)).toBe(false);
  });

  it("gives the same answer on repeated calls (no shared regex state)", () => {
    expect([
      containsSecret(`${"#".repeat(80)}\nAPI_TOKEN=one1`),
      containsSecret("API_TOKEN=two2"),
    ]).toEqual([true, true]);
  });

  it("flags the value of a sensitive environment variable", () => {
    process.env.ACCORD_TEST_SECRET_TOKEN = "zq9-unique-value-123";
    try {
      expect(containsSecret("x zq9-unique-value-123 y")).toBe(true);
    } finally {
      delete process.env.ACCORD_TEST_SECRET_TOKEN;
    }
  });

  it("stays fast on long runs of word characters", () => {
    const started = performance.now();
    for (const text of [
      "y".repeat(262144),
      `x://${"u".repeat(262144)}:`,
      "token".repeat(52428),
      "a.".repeat(131072),
    ]) {
      containsSecret(text);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });

  // Digit-free and lower-case values: the round-2 gate only caught values that mixed letters and
  // digits, so a plain-word password in a `key=value` line or a quoted literal passed.
  it.each([
    ["lower-case key=value, digit-free", "db_password=sunshine"],
    ["properties key, digit-free", "spring.datasource.password=SuperSecretProdPassword"],
    ["upper-case env key with a colon", "DB_PASSWORD: sunshine"],
    ["quoted literal, digit-free", 'password = "correcthorsebattery"'],
    ["SQL IDENTIFIED BY", "CREATE USER app IDENTIFIED BY 'sunshine99';"],
    ["SQL PASSWORD keyword", "ALTER ROLE app WITH PASSWORD 'sunshinesun';"],
    ["Gradle storePassword", "storePassword 'sunshinesun'"],
    ["AIza key in a call", `initMap(${"AIza"}${"Sy0123456789".repeat(3).slice(0, 35)})`],
    ["restricted Stripe key", `${"rk"}_live_${"a1B2c3D4".repeat(3)}`],
    ["URL credentials with a digit-free password", "postgres://app:sunshine@db/app"],
  ])("flags %s", (_label, text) => {
    expect(containsSecret(text)).toBe(true);
  });

  // References and type names that carry a digit, so the mixed-value rule alone would flag them.
  it.each([
    ["property access with a digit", "token: process.env.TOKEN2"],
    ["quoted env reference with a digit", 'api_key: "$API_KEY2"'],
    ["config path with a digit", "password: config.db.pass1"],
    ["URL-valued key", "tokenUrl=https://auth.example.com/oauth2/token"],
    ["name of a secret, not its value", 'secretName = "prod-db-credentials"'],
    ["typed env key", "  DB_PASSWORD: string"],
    ["JSON schema type", '{"password": "string"}'],
    ["relative path value", "key_file=./certs/server1.pem"],
    ["home path value", "token_path=~/tokens/dev1"],
    ["CLI usage line with a type placeholder", "  --api-key=string   API key to send"],
  ])("does not flag %s", (_label, text) => {
    expect(containsSecret(text)).toBe(false);
  });

  it("documents the known miss: a lower-case key: value with a digit-free value", () => {
    expect(containsSecret("db_password: sunshine")).toBe(false);
  });

  // Inputs that made the round-2 gate backtrack for seconds or minutes on one 256 KiB line.
  it.each([
    ["newline runs", "\n".repeat(262144)],
    ["space-newline runs", " \n".repeat(131072)],
    ["CRLF runs", "\r\n".repeat(131072)],
    ["repeated KEY", "KEY".repeat(87381)],
    ["repeated TOKEN=", "TOKEN=".repeat(43690)],
    ["repeated -eyJ", "-eyJ".repeat(65536)],
    ["repeated BEGIN lines", "-----BEGIN \n".repeat(21845)],
    ["repeated key: lines", "password: \n".repeat(23831)],
  ])("stays fast on %s", (_label, text) => {
    const started = performance.now();
    containsSecret(text);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
