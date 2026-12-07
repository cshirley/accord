import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type PiManifest = {
  schema_version: string;
  host: string;
  package: string;
  assets: {
    skills: string[];
  };
  requires?: {
    pi_extensions?: string[];
    cli?: string[];
    tools?: string[];
    accord_tools?: string[];
  };
};

type PackageJson = {
  pi?: { skills?: string[] };
};

const pkgRoot = join(import.meta.dir, "..");
const repoRoot = join(pkgRoot, "..", "..");
const manifestPath = join(pkgRoot, "manifest.pi.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PiManifest;
const failures: string[] = [];

function fail(message: string): void {
  failures.push(message);
}

function frontmatterName(markdown: string): string | null {
  const match = /^---\n([\s\S]*?)\n---/.exec(markdown);
  if (!match) return null;
  const name = /^name:\s*(.+?)\s*$/m.exec(match[1]);
  return name?.[1]?.replace(/^['"]|['"]$/g, "") ?? null;
}

function sameList(label: string, actual: string[], expected: string[]): void {
  const a = [...actual].sort();
  const e = [...expected].sort();
  if (JSON.stringify(a) !== JSON.stringify(e)) {
    fail(`${label} mismatch\n  actual:   ${a.join(", ")}\n  expected: ${e.join(", ")}`);
  }
}

if (manifest.schema_version !== "1.0") fail("manifest.pi schema_version must be 1.0");
if (manifest.host !== "pi") fail("manifest.pi host must be pi");
if (manifest.package !== "@clive.shirley/accord-skills") {
  fail(`manifest.pi package must be @clive.shirley/accord-skills (got ${manifest.package})`);
}

for (const skill of manifest.assets.skills) {
  const skillPath = join(pkgRoot, "skills", skill, "SKILL.md");
  if (!existsSync(skillPath)) {
    fail(`missing skill asset: ${skillPath}`);
    continue;
  }
  const name = frontmatterName(readFileSync(skillPath, "utf8"));
  if (name !== skill) fail(`skill ${skill} frontmatter name is ${name ?? "missing"}`);
}

const pkgSkills = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")) as PackageJson;
const localPiSkills = (pkgSkills.pi?.skills ?? []).map(
  (entry) => entry.replace(/\/+$/, "").split("/").pop() ?? entry,
);
sameList("accord-skills package.json pi.skills vs manifest", localPiSkills, manifest.assets.skills);

const rootPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as PackageJson;
const rootPiSkills = (rootPkg.pi?.skills ?? []).map(
  (entry) => entry.replace(/\/+$/, "").split("/").pop() ?? entry,
);
sameList("root package.json pi.skills vs manifest", rootPiSkills, manifest.assets.skills);

if (!manifest.requires?.tools?.includes("subagent")) {
  fail("manifest.pi must declare the subagent tool dependency");
}

if (!manifest.requires?.cli?.includes("accord-tools")) {
  fail(
    "manifest.pi must declare the accord-tools CLI dependency (skills run git/gh tools through it)",
  );
}

if (manifest.requires?.pi_extensions?.includes("@clive.shirley/accord-git")) {
  fail("manifest.pi must not depend on the accord-git extension: its tools run via accord-tools");
}

const reviewAgentsDir = join(repoRoot, "packages", "accord-assets", "agents", "accord");
for (const agent of ["review-code", "review-security", "review-test"]) {
  const agentPath = join(reviewAgentsDir, `${agent}.md`);
  if (!existsSync(agentPath)) fail(`missing review agent for standalone install: ${agentPath}`);
}

const installScript = join(pkgRoot, "scripts", "install-review-agents.ts");
if (!existsSync(installScript)) fail(`missing ${installScript}`);

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(`accord-skills validation passed (${manifest.assets.skills.length} skills)`);
