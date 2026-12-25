import { describe, expect, test } from "bun:test";
import {
  BraveApiError,
  aggregatePages,
  createUsageLoader,
  estimateRowCost,
  fetchMonthUsage,
  friendlyBraveError,
  type AdminUsagePage,
  type MonthUsage,
} from "./brave.js";

const searchPage: AdminUsagePage = {
  data: [
    {
      starting_at: "2026-12-01T00:00:00Z",
      ending_at: "2026-12-02T00:00:00Z",
      results: [{ plan_id: "plan_search", requests: 100, queries: null, input_tokens: null, output_tokens: null }],
    },
    {
      starting_at: "2026-12-02T00:00:00Z",
      ending_at: "2026-12-03T00:00:00Z",
      results: [{ plan_id: "plan_search", requests: 42, queries: null, input_tokens: null, output_tokens: null }],
    },
  ],
  plans: {
    plan_search: { name: "Search", billing_model: "prepaid_credits", billed_on: ["requests"] },
  },
  has_more: false,
  data_refreshed_at: "2026-12-25T09:00:00Z",
};

async function rejection(promise: Promise<unknown>): Promise<BraveApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof BraveApiError) return error;
    throw error;
  }
  throw new Error("Expected Brave API request to fail");
}

describe("aggregatePages", () => {
  test("sums requests and estimates Search cost at $5 per 1,000", () => {
    const agg = aggregatePages([searchPage]);
    expect(agg.requests).toBe(142);
    expect(agg.estimatedCostUsd).toBe(0.71);
    expect(agg.plans[0]?.name).toBe("Search");
    expect(agg.dataRefreshedAt).toBe("2026-12-25T09:00:00Z");
  });

  test("treats null measures as zero and prices Answers on queries and tokens", () => {
    const page: AdminUsagePage = {
      data: [{
        results: [{
          plan_id: "plan_answers", requests: null, queries: 10,
          input_tokens: 1_000_000, output_tokens: 500_000,
        }],
      }],
      plans: { plan_answers: { name: "Answers", billing_model: "metered_postpaid", billed_on: ["queries", "input_tokens", "output_tokens"] } },
    };
    expect(aggregatePages([page]).estimatedCostUsd).toBe(7.54);
  });

  test("estimateRowCost prices Autosuggest at $5 per 10,000 requests", () => {
    expect(estimateRowCost(
      { requests: 10_000 },
      { id: "p", name: "Autosuggest", billingModel: "", billedOn: ["requests"] },
    )).toBe(5);
  });
});

describe("fetchMonthUsage", () => {
  test("queries the current UTC month with group_by=plan_id and paginates", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      const page = url.includes("page=tok") ? 1 : 0;
      const body: AdminUsagePage = page === 0
        ? { data: [], plans: {}, has_more: true, next_page: "tok" }
        : { data: searchPage.data, plans: searchPage.plans, has_more: false, data_refreshed_at: "2026-12-25T09:00:00Z" };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const usage = await fetchMonthUsage("bsk_admin_live_test", new Date("2026-12-25T10:00:00Z"), fakeFetch);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("starting_at=2026-12-01T00%3A00%3A00.000Z");
    expect(calls[0]).toContain("bucket_width=1d");
    expect(calls[0]).toContain("group_by=plan_id");
    expect(usage.month).toBe("2026-12");
    expect(usage.requests).toBe(142);
  });

  test("surfaces non-OK Admin API responses", async () => {
    const fakeFetch = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    await expect(fetchMonthUsage("bad", new Date("2026-12-25T10:00:00Z"), fakeFetch))
      .rejects.toThrow("Brave Admin /usage 401");
  });

  test("uses Retry-After for retryable Admin rate limits", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: { code: "ADMIN_RATE_LIMITED" } }), {
      status: 429,
      headers: { "Retry-After": "3", "X-RateLimit-Reset": "9, 1000" },
    })) as unknown as typeof fetch;
    const error = await rejection(fetchMonthUsage("key", new Date("2026-12-25T10:00:00Z"), fakeFetch));
    expect(error.code).toBe("ADMIN_RATE_LIMITED");
    expect(error.retryAfterMs).toBe(3_000);
    expect(error.retryable).toBe(true);
  });

  test("falls back to the first rate-limit reset value", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: { code: "ADMIN_RATE_LIMITED" } }), {
      status: 429,
      headers: { "X-RateLimit-Reset": "2, 1234" },
    })) as unknown as typeof fetch;
    const error = await rejection(fetchMonthUsage("key", new Date("2026-12-25T10:00:00Z"), fakeFetch));
    expect(error.retryAfterMs).toBe(2_000);
  });

  test("does not automatically retry a monthly quota error", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: { code: "QUOTA_LIMITED" } }), {
      status: 429,
      headers: { "Retry-After": "3" },
    })) as unknown as typeof fetch;
    const error = await rejection(fetchMonthUsage("key", new Date("2026-12-25T10:00:00Z"), fakeFetch));
    expect(error.retryable).toBe(false);
    expect(error.retryAfterMs).toBeNull();
  });
});

describe("friendlyBraveError", () => {
  test("does not expose the raw API error to the widget", () => {
    expect(friendlyBraveError(new BraveApiError(429, "raw response", { code: "ADMIN_RATE_LIMITED" })))
      .toBe("Brave is rate limiting requests.");
    expect(friendlyBraveError(new BraveApiError(429, "raw response", { code: "QUOTA_LIMITED", retryable: false })))
      .toBe("Brave's monthly quota is exhausted. It will reset next month.");
  });
});

describe("createUsageLoader", () => {
  const usage: MonthUsage = {
    month: "2026-12",
    requests: 142,
    queries: 0,
    inputTokens: 0,
    outputTokens: 0,
    plans: [],
    estimatedCostUsd: 0.71,
    dataRefreshedAt: "2026-12-25T09:00:00Z",
  };

  test("coalesces concurrent calls and reuses a successful response", async () => {
    let calls = 0;
    let resolve!: (value: MonthUsage) => void;
    const response = new Promise<MonthUsage>((done) => { resolve = done; });
    const load = createUsageLoader(() => {
      calls += 1;
      return response;
    }, () => 1_000);

    const first = load("bsk_admin_live_test");
    const second = load("bsk_admin_live_test");
    await Promise.resolve();
    expect(calls).toBe(1);
    resolve(usage);
    await expect(first).resolves.toEqual(usage);
    await expect(second).resolves.toEqual(usage);
    await expect(load("bsk_admin_live_test")).resolves.toEqual(usage);
    expect(calls).toBe(1);
  });

  test("backs off after a 429 instead of retrying on every refresh", async () => {
    let now = 1_000;
    let calls = 0;
    const load = createUsageLoader(async () => {
      calls += 1;
      throw new BraveApiError(429, "Brave Admin /usage 429: slow down", { retryAfterMs: 1_000 });
    }, () => now);

    const first = await rejection(load("bsk_admin_live_test"));
    expect(first.retryAfterMs).toBe(1_000);
    const cached = await rejection(load("bsk_admin_live_test"));
    expect(cached.retryAfterMs).toBe(1_000);
    expect(calls).toBe(1);

    now += 1_000;
    const second = await rejection(load("bsk_admin_live_test"));
    expect(second.retryAfterMs).toBe(2_000);
    expect(calls).toBe(2);
  });

  test("never shortens a server-provided retry delay", async () => {
    const load = createUsageLoader(async () => {
      throw new BraveApiError(429, "rate limited", { retryAfterMs: 300_000 });
    }, () => 1_000);

    const error = await rejection(load("bsk_admin_live_test"));
    expect(error.retryAfterMs).toBe(300_000);
  });
});
