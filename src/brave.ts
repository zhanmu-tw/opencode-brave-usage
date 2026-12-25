// Brave Search API Admin API client.
//
// The Admin API is read-only and reports usage, not balances:
//   GET https://api.search.brave.com/admin/v1/usage
// Auth: Authorization: Bearer <admin key> (bsk_admin_live_...), scope usage:read.
// There is no credits/balance endpoint, so "credits left" here is derived:
// remaining = monthlyCap - requests used this UTC month (default cap 1000,
// matching the $5 free monthly allowance at $5 per 1,000 Search requests).
// Cost is estimated from the published pricing, not reported by Brave.

export const ADMIN_BASE = "https://api.search.brave.com/admin/v1";
export const API_VERSION = "2026-12-07";
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const ERROR_CACHE_TTL_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 1_000;
const DEFAULT_OVERLOAD_BACKOFF_MS = 5_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 60_000;
export const DEFAULT_MONTHLY_CAP = 1000;
export const DEFAULT_FREE_ALLOWANCE_USD = 5;

export interface UsageResult {
  api_key_id?: string | null;
  endpoint?: string | null;
  plan_id?: string | null;
  requests?: number | null;
  queries?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
}

export interface UsageBucket {
  starting_at?: string;
  ending_at?: string;
  results?: UsageResult[];
}

export interface PlanInfo {
  id: string;
  name: string;
  billingModel: string;
  billedOn: string[];
}

export interface AdminUsagePage {
  data?: UsageBucket[];
  api_keys?: Record<string, unknown>;
  plans?: Record<string, { name?: string; billing_model?: string; billed_on?: string[] }>;
  has_more?: boolean;
  next_page?: string | null;
  data_refreshed_at?: string | null;
}

export interface MonthUsage {
  month: string;
  requests: number;
  queries: number;
  inputTokens: number;
  outputTokens: number;
  plans: PlanInfo[];
  estimatedCostUsd: number;
  dataRefreshedAt: string | null;
}

export interface BraveApiErrorOptions {
  code?: string | null;
  retryAfterMs?: number | null;
  retryable?: boolean;
}

export class BraveApiError extends Error {
  public readonly code: string | null;
  public readonly retryAfterMs: number | null;
  public readonly retryable: boolean;

  constructor(
    public readonly status: number,
    message: string,
    options: BraveApiErrorOptions = {},
  ) {
    super(message);
    this.name = "BraveApiError";
    this.code = options.code ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.retryable = options.retryable ?? (status === 429 || status === 503);
  }
}

function errorCode(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown } };
    return typeof parsed.error?.code === "string" ? parsed.error.code : null;
  } catch {
    return null;
  }
}

function secondsValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const seconds = Number(value.trim());
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function calculateRetryAfterMs(headers: Headers, status: number): number {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = secondsValue(retryAfter);
    if (seconds !== null) return Math.max(1_000, seconds * 1_000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(1_000, date - Date.now());
  }

  // Admin responses use Retry-After. The reset header is a fallback for
  // responses that omit it; its first value is the per-second window.
  const reset = headers.get("x-ratelimit-reset")?.split(",")[0];
  const resetSeconds = secondsValue(reset);
  const fallbackMs = status === 503 ? DEFAULT_OVERLOAD_BACKOFF_MS : DEFAULT_RATE_LIMIT_BACKOFF_MS;
  return Math.max(1_000, (resetSeconds ?? fallbackMs / 1_000) * 1_000);
}

function isNonRetryableCode(code: string | null): boolean {
  return code === "QUOTA_LIMITED" || code === "ADMIN_QUOTA_LIMITED" ||
    code === "USAGE_LIMIT_EXCEEDED" || code === "CREDIT_EXHAUSTED";
}

export function friendlyBraveError(err: unknown): string {
  if (err instanceof BraveApiError) {
    if (err.code === "QUOTA_LIMITED" || err.code === "ADMIN_QUOTA_LIMITED" || err.code === "USAGE_LIMIT_EXCEEDED") {
      return "Brave's monthly quota is exhausted. It will reset next month.";
    }
    if (err.code === "CREDIT_EXHAUSTED") {
      return "Brave credits are exhausted. Please top up your Brave plan.";
    }
    if (err.status === 429) return "Brave is rate limiting requests.";
    if (err.status === 503) return "Brave is temporarily busy.";
    if (err.status === 401) return "Brave rejected the admin key. Check BRAVE_ADMIN_KEY.";
    if (err.status === 403) return "The Brave admin key does not have usage read permission.";
  }
  return "Couldn't read Brave usage right now. Please try again later.";
}

function withRetryAfter(error: Error, retryAfterMs: number): Error {
  if (!(error instanceof BraveApiError) || !error.retryable) return error;
  return new BraveApiError(error.status, error.message, {
    code: error.code,
    retryAfterMs,
    retryable: true,
  });
}

function num(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function planList(page: AdminUsagePage): PlanInfo[] {
  return Object.entries(page.plans ?? {}).map(([id, plan]) => ({
    id,
    name: typeof plan?.name === "string" ? plan.name : "Plan",
    billingModel: typeof plan?.billing_model === "string" ? plan.billing_model : "",
    billedOn: Array.isArray(plan?.billed_on) ? plan.billed_on.filter((v): v is string => typeof v === "string") : [],
  }));
}

/** Estimated USD for one usage row, from published pricing by plan. */
export function estimateRowCost(row: UsageResult, plan?: PlanInfo): number {
  const name = (plan?.name ?? "").toLowerCase();
  const billedOn = plan?.billedOn ?? [];
  if (name.includes("answer") || billedOn.includes("queries") || billedOn.includes("input_tokens")) {
    return (
      num(row.queries) * 0.004 +
      num(row.input_tokens) * (5 / 1_000_000) +
      num(row.output_tokens) * (5 / 1_000_000)
    );
  }
  if (name.includes("suggest") || name.includes("spellcheck")) {
    return num(row.requests) * 0.0005;
  }
  return num(row.requests) * 0.005;
}

export function aggregatePages(pages: AdminUsagePage[]): Omit<MonthUsage, "month"> {
  // Two passes: collect every plan first, then cost rows, so a plan that only
  // appears in the plans map of a later page still prices its earlier rows.
  const plans = new Map<string, PlanInfo>();
  for (const page of pages) for (const plan of planList(page)) plans.set(plan.id, plan);
  const agg = { requests: 0, queries: 0, inputTokens: 0, outputTokens: 0, plans, estimatedCostUsd: 0, dataRefreshedAt: null as string | null };
  for (const page of pages) {
    if (page.data_refreshed_at) agg.dataRefreshedAt = page.data_refreshed_at;
    for (const bucket of page.data ?? []) {
      for (const row of bucket.results ?? []) {
        agg.requests += num(row.requests);
        agg.queries += num(row.queries);
        agg.inputTokens += num(row.input_tokens);
        agg.outputTokens += num(row.output_tokens);
        agg.estimatedCostUsd += estimateRowCost(row, row.plan_id ? agg.plans.get(row.plan_id) : undefined);
      }
    }
  }
  return {
    requests: agg.requests,
    queries: agg.queries,
    inputTokens: agg.inputTokens,
    outputTokens: agg.outputTokens,
    plans: [...agg.plans.values()],
    estimatedCostUsd: Math.round(agg.estimatedCostUsd * 100) / 100,
    dataRefreshedAt: agg.dataRefreshedAt,
  };
}

export async function fetchMonthUsage(
  adminKey: string,
  now = new Date(),
  fetchFn: typeof fetch = fetch,
): Promise<MonthUsage> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const params = new URLSearchParams({
    starting_at: start.toISOString(),
    ending_at: now.toISOString(),
    bucket_width: "1d",
    limit: "31",
  });
  params.append("group_by", "plan_id");

  const pages: AdminUsagePage[] = [];
  let nextPage: string | undefined;
  for (let page = 0; page < 6; page++) {
    const q = new URLSearchParams(params);
    if (nextPage) q.set("page", nextPage);
    const res = await fetchFn(`${ADMIN_BASE}/usage?${q.toString()}`, {
      headers: { Authorization: `Bearer ${adminKey}`, "api-version": API_VERSION },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const code = errorCode(body);
      const retryable = !isNonRetryableCode(code) && (res.status === 429 || res.status === 503);
      throw new BraveApiError(
        res.status,
        `Brave Admin /usage ${res.status}: ${body.slice(0, 200)}`,
        {
          code,
          retryAfterMs: retryable ? calculateRetryAfterMs(res.headers, res.status) : null,
          retryable,
        },
      );
    }
    const json = (await res.json()) as AdminUsagePage;
    pages.push(json);
    if (!json.has_more || !json.next_page) break;
    nextPage = json.next_page;
  }
  return {
    month: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`,
    ...aggregatePages(pages),
  };
}

/**
 * Coalesce concurrent calls and cache successes and failures. Retryable
 * rate-limit errors carry a decreasing retry delay to other callers, while
 * repeated failures use exponential backoff capped at one minute.
 */
export function createUsageLoader(
  fetchUsage: (adminKey: string) => Promise<MonthUsage> = fetchMonthUsage,
  now: () => number = Date.now,
) {
  const cache = new Map<string, { at: number; usage: MonthUsage }>();
  const failures = new Map<string, {
    at: number;
    ttl: number;
    error: Error;
    retryAt: number | null;
  }>();
  const pending = new Map<string, Promise<MonthUsage>>();
  const attempts = new Map<string, number>();

  return async (adminKey: string): Promise<MonthUsage> => {
    const current = now();
    const cached = cache.get(adminKey);
    if (cached && current - cached.at < CACHE_TTL_MS) return cached.usage;

    const failed = failures.get(adminKey);
    if (failed && current - failed.at < failed.ttl) {
      if (failed.retryAt !== null) {
        throw withRetryAfter(failed.error, Math.max(1, failed.retryAt - current));
      }
      throw failed.error;
    }

    const existing = pending.get(adminKey);
    if (existing) return existing;

    const request = (async () => {
      try {
        const usage = await Promise.resolve().then(() => fetchUsage(adminKey));
        cache.set(adminKey, { at: now(), usage });
        failures.delete(adminKey);
        attempts.delete(adminKey);
        return usage;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        const apiError = error instanceof BraveApiError ? error : null;
        const baseRetryAfterMs = apiError?.retryable
          ? apiError.retryAfterMs ?? (apiError.status === 503 ? DEFAULT_OVERLOAD_BACKOFF_MS : DEFAULT_RATE_LIMIT_BACKOFF_MS)
          : null;
        const attempt = attempts.get(adminKey) ?? 0;
        // Never shorten a server-provided Retry-After. Cap only exponential
        // growth so a persistent rate limit cannot cause a tight retry loop.
        const retryAfterMs = baseRetryAfterMs === null
          ? null
          : Math.min(
              Math.max(baseRetryAfterMs, MAX_RATE_LIMIT_BACKOFF_MS),
              baseRetryAfterMs * 2 ** Math.min(attempt, 10),
            );
        const normalized = retryAfterMs === null ? error : withRetryAfter(error, retryAfterMs);
        const failureAt = now();
        failures.set(adminKey, {
          at: failureAt,
          ttl: retryAfterMs ?? (apiError ? CACHE_TTL_MS : ERROR_CACHE_TTL_MS),
          error: normalized,
          retryAt: retryAfterMs === null ? null : failureAt + retryAfterMs,
        });
        if (retryAfterMs === null) attempts.delete(adminKey);
        else attempts.set(adminKey, attempt + 1);
        throw normalized;
      } finally {
        pending.delete(adminKey);
      }
    })();
    pending.set(adminKey, request);
    return request;
  };
}
