import { describe, expect, test } from "bun:test";
import { aggregatePages, estimateRowCost, fetchMonthUsage, type AdminUsagePage } from "./brave.js";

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
});
