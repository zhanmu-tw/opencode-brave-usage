import { Plugin } from "@opencode/plugin";
import { fileURLToPath } from "node:url";
import { BraveUsage } from "./rpc.js";
import {
  BraveApiError,
  createUsageLoader,
  DEFAULT_FREE_ALLOWANCE_USD,
  DEFAULT_MONTHLY_CAP,
  friendlyBraveError,
  type MonthUsage,
} from "./brave.js";
import { readPluginOptionsFromDisk } from "./config.js";

const PLUGIN_DIR = fileURLToPath(new URL("..", import.meta.url));

interface BraveOptions {
  adminKey?: unknown;
  monthlyCap?: unknown;
  freeAllowanceUsd?: unknown;
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function usableKey(value: unknown): string | undefined {
  return typeof value === "string" && value.startsWith("bsk_admin_") && !value.includes("REPLACE")
    ? value
    : undefined;
}

export default Plugin.define({
  id: "brave-usage",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as BraveOptions;
    const fallbackKey = usableKey(options.adminKey);
    const fallbackCap = positiveNumber(options.monthlyCap, DEFAULT_MONTHLY_CAP);
    const fallbackAllowance = positiveNumber(options.freeAllowanceUsd, DEFAULT_FREE_ALLOWANCE_USD);

    // Coalesce concurrent RPCs and cache responses per resolved key. The key
    // itself is never logged, and a key change never serves stale data.
    const loadUsage = createUsageLoader();

    async function status() {
      // Resolve fresh on every call: env first, then re-read the global
      // config file, then setup-time options. A server that started before
      // the key was added therefore picks it up without a restart.
      const fresh = readPluginOptionsFromDisk(PLUGIN_DIR);
      const adminKey =
        process.env.BRAVE_ADMIN_KEY?.trim() || fresh?.adminKey || fallbackKey;
      const cap = fresh?.monthlyCap ?? fallbackCap;
      const freeAllowanceUsd = fresh?.freeAllowanceUsd ?? fallbackAllowance;

      const fetchedAt = new Date().toISOString();
      const base = {
        configured: Boolean(adminKey),
        month: fetchedAt.slice(0, 7),
        requests: 0, queries: 0, inputTokens: 0, outputTokens: 0,
        cap, remaining: cap,
        estimatedCostUsd: 0, freeAllowanceUsd,
        dataRefreshedAt: null as string | null,
        fetchedAt,
        retryAfterMs: null as number | null,
        plans: [] as MonthUsage["plans"],
        error: null as string | null,
      };
      if (!adminKey) {
        return { ...base, configured: false, error: "No Brave admin key set (BRAVE_ADMIN_KEY env, or plugin option adminKey)" };
      }
      try {
        const usage = await loadUsage(adminKey);
        return {
          ...base, configured: true, month: usage.month, requests: usage.requests, queries: usage.queries,
          inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
          remaining: Math.max(0, cap - usage.requests),
          estimatedCostUsd: usage.estimatedCostUsd, dataRefreshedAt: usage.dataRefreshedAt, plans: usage.plans,
        };
      } catch (err) {
        const apiError = err instanceof BraveApiError ? err : null;
        return {
          ...base,
          configured: true,
          error: friendlyBraveError(err),
          retryAfterMs: apiError?.retryable ? apiError.retryAfterMs : null,
        };
      }
    }

    await ctx.rpc.register(BraveUsage, {
      status: async () => status(),
    });
  },
});
