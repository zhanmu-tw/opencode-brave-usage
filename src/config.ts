import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface BravePluginOptions {
  adminKey?: string;
  monthlyCap?: number;
  freeAllowanceUsd?: number;
}

function isUsableKey(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("bsk_admin_") && !value.includes("REPLACE");
}

function asOptions(value: unknown): BravePluginOptions | undefined {
  if (!value || typeof value !== "object") return undefined;
  const o = value as Record<string, unknown>;
  return {
    ...(isUsableKey(o.adminKey) ? { adminKey: o.adminKey } : {}),
    ...(typeof o.monthlyCap === "number" && o.monthlyCap > 0 ? { monthlyCap: o.monthlyCap } : {}),
    ...(typeof o.freeAllowanceUsd === "number" && o.freeAllowanceUsd > 0
      ? { freeAllowanceUsd: o.freeAllowanceUsd }
      : {}),
  };
}

/** Find this plugin's entry in a parsed opencode.json(c) text and return its options. */
export function parsePluginOptions(configText: string, pluginDir: string): BravePluginOptions | undefined {
  try {
    const stripped = configText.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
    const cfg = JSON.parse(stripped) as { plugins?: unknown };
    if (!Array.isArray(cfg.plugins)) return undefined;
    for (const entry of cfg.plugins) {
      if (!entry || typeof entry !== "object") continue;
      const pkg = (entry as Record<string, unknown>).package;
      if (typeof pkg !== "string") continue;
      if (pkg === pluginDir || pkg.endsWith(pluginDir) || pkg.includes("opencode-brave-usage")) {
        return asOptions((entry as Record<string, unknown>).options);
      }
    }
  } catch {
    // Malformed config: fall through to setup-time options / env.
  }
  return undefined;
}

/**
 * Re-read the global opencode.json(c) from disk. Deliberately fresh on every
 * call: a server instance that set up before the key was added must not keep
 * serving "no key" forever, which is what setup-time option capture did.
 */
export function readPluginOptionsFromDisk(pluginDir: string): BravePluginOptions | undefined {
  const base = process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    try {
      const found = parsePluginOptions(readFileSync(path.join(base, "opencode", name), "utf8"), pluginDir);
      if (found) return found;
    } catch {
      // Missing or unreadable: try the next candidate.
    }
  }
  return undefined;
}
