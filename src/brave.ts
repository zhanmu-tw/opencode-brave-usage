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
      throw new Error(`Brave Admin /usage ${res.status}: ${body.slice(0, 200)}`);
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
