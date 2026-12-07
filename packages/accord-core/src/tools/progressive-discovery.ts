/**
 * Progressive Pi tool discovery — env gate for packages that keep tools inactive
 * until needed (pi-accord `dev_*` bundles via active-set.ts).
 */

/** Master switch: `PI_PROGRESSIVE_TOOLS=0` disables all packages. */
export function isProgressiveToolsEnabled(packageEnvVar?: string): boolean {
  const master = process.env.PI_PROGRESSIVE_TOOLS?.trim();
  if (master) {
    if (isDisabledToken(master)) return false;
    if (isEnabledToken(master)) return true;
  }
  if (packageEnvVar) {
    const pkg = process.env[packageEnvVar]?.trim();
    if (pkg) {
      if (isDisabledToken(pkg)) return false;
      if (isEnabledToken(pkg)) return true;
    }
  }
  return true;
}

function isDisabledToken(raw: string): boolean {
  const lower = raw.toLowerCase();
  return raw === "0" || lower === "false" || lower === "no" || lower === "off";
}

function isEnabledToken(raw: string): boolean {
  const lower = raw.toLowerCase();
  return raw === "1" || lower === "true" || lower === "yes" || lower === "on";
}
