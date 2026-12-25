import plugin from "@opencode/plugin";
import ui from "@opencode/ui";

interface BraveStatus {
  configured: boolean;
  month: string;
  requests: number;
  queries: number;
  inputTokens: number;
  outputTokens: number;
  cap: number;
  remaining: number;
  estimatedCostUsd: number;
  freeAllowanceUsd: number;
  dataRefreshedAt: string | null;
  fetchedAt: string;
  plans: Array<{ id: string; name: string; billingModel: string; billedOn: string[] }>;
  error: string | null;
}

interface BraveState {
  loading: boolean;
  status: BraveStatus | null;
  fetchError: string | null;
  fetchDetail: string | null;
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const changed = ctx.CreateSignal();
  const state: BraveState = { loading: true, status: null, fetchError: null, fetchDetail: null };

  // Fallback for when the window's active server is not the one running the
  // server half (Desktop paired to a remote agent server). The GUI then
  // calls Brave's Admin API directly with the key from this plugin's
  // opencode.json(c) entry. Preferred path is still the server RPC.
  const guiAdminKey = (ctx as any).options?.adminKey as unknown;
  const directKey =
    typeof guiAdminKey === "string" && guiAdminKey.startsWith("bsk_admin_") && !guiAdminKey.includes("REPLACE")
      ? guiAdminKey
      : undefined;

  async function fetchDirect(key: string): Promise<BraveStatus> {
    const Http = ctx.GetService("Http");
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const params = new URLSearchParams({
      starting_at: start.toISOString(),
      ending_at: now.toISOString(),
      bucket_width: "1d",
      limit: "31",
    });
    params.append("group_by", "plan_id");
    let requests = 0, queries = 0, inputTokens = 0, outputTokens = 0, estimatedCostUsd = 0;
    let dataRefreshedAt: string | null = null;
    const plans = new Map<string, BraveStatus["plans"][number]>();
    let nextPage: string | undefined;
    for (let page = 0; page < 6; page++) {
      const q = new URLSearchParams(params);
      if (nextPage) q.set("page", nextPage);
      const res = await Http.FetchAsync({
        url: `https://api.search.brave.com/admin/v1/usage?${q.toString()}`,
        headers: { Authorization: `Bearer ${key}`, "api-version": "2026-12-07" },
        timeout: 15,
      });
      if (!res.ok) throw new Error(`Brave Admin /usage ${res.status}${res.text ? `: ${res.text.slice(0, 120)}` : ""}`);
      const json = (res.json ?? (res.text ? JSON.parse(res.text) : undefined)) as any;
      if (json?.data_refreshed_at) dataRefreshedAt = json.data_refreshed_at;
      for (const [id, plan] of Object.entries<any>(json?.plans ?? {})) {
        plans.set(id, {
          id, name: typeof plan?.name === "string" ? plan.name : "Plan",
          billingModel: typeof plan?.billing_model === "string" ? plan.billing_model : "",
          billedOn: Array.isArray(plan?.billed_on) ? plan.billed_on : [],
        });
      }
      for (const bucket of json?.data ?? []) {
        for (const row of bucket.results ?? []) {
          const plan = row.plan_id ? plans.get(row.plan_id) : undefined;
          const name = (plan?.name ?? "").toLowerCase();
          requests += row.requests ?? 0;
          queries += row.queries ?? 0;
          inputTokens += row.input_tokens ?? 0;
          outputTokens += row.output_tokens ?? 0;
          if (name.includes("answer")) {
            estimatedCostUsd += (row.queries ?? 0) * 0.004 + (row.input_tokens ?? 0) * (5 / 1_000_000) + (row.output_tokens ?? 0) * (5 / 1_000_000);
          } else if (name.includes("suggest") || name.includes("spellcheck")) {
            estimatedCostUsd += (row.requests ?? 0) * 0.0005;
          } else {
            estimatedCostUsd += (row.requests ?? 0) * 0.005;
          }
        }
      }
      if (!json?.has_more || !json?.next_page) break;
      nextPage = json.next_page;
    }
    const cap = 1000;
    return {
      configured: true,
      month: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`,
      requests, queries, inputTokens, outputTokens,
      cap, remaining: Math.max(0, cap - requests),
      estimatedCostUsd: Math.round(estimatedCostUsd * 100) / 100,
      freeAllowanceUsd: 5,
      dataRefreshedAt,
      fetchedAt: new Date().toISOString(),
      plans: [...plans.values()],
      error: null,
    };
  }

  async function tryRpc(options?: { server?: string }): Promise<BraveStatus | null> {
    const res = await Server.RpcAsync("brave-usage", "status", {}, options);
    if (res.ok && res.json && typeof res.json === "object") {
      const status = res.json as BraveStatus;
      if (status.configured && !status.error) return status;
    }
    return null;
  }

  async function refresh() {
    // Try the active server first, then every other connected server. The
    // plugin's server half may only be installed on one of them (for
    // example, the local service while the active session is on a remote
    // agent), and the web client cannot call Brave directly due to CORS.
    const targets: Array<{ server?: string }> = [{}];
    try {
      const Servers = ctx.GetService("Servers");
      const list = Servers.List() as Array<{ key: string; current?: boolean }>;
      for (const server of list) {
        if (!targets.some((t) => t.server === server.key)) targets.push({ server: server.key });
      }
    } catch {
      // Servers list unavailable: active server only.
    }
    for (const target of targets) {
      try {
        const status = await tryRpc(target);
        if (status) {
          state.status = status;
          state.fetchError = null;
          state.fetchDetail = null;
          state.loading = false;
          changed.Fire();
          return;
        }
      } catch {
        // Try the next server.
      }
    }
    if (directKey) {
      try {
        state.status = await fetchDirect(directKey);
        state.fetchError = null;
        state.fetchDetail = null;
      } catch (err) {
        state.fetchError = "Could not reach the Brave usage server plugin or Brave directly";
        state.fetchDetail = err instanceof Error ? err.message : String(err);
      }
    } else {
      state.fetchError = "Could not reach the Brave usage server plugin";
      state.fetchDetail = null;
    }
    state.loading = false;
    changed.Fire();
  }

  const tick = () => {
    void refresh();
    task.delay(300, tick);
  };
  task.spawn(refresh);
  task.delay(300, tick);

  ctx.AddCommand({
    id: "refresh",
    title: "Brave: refresh credits",
    run: () => {
      void refresh();
    },
  });

  ctx.AddSlot({
    id: "brave-usage",
    at: "sidebar.section",
    render: (view) => {
      const version = changed.Version();
      return view.Memo("brave-usage", `${state.loading}:${state.status?.month}:${state.status?.remaining}:${state.status?.requests}:${state.status?.dataRefreshedAt}:${state.fetchError}:${state.fetchDetail}:${version}`, () => {
        if (state.loading && !state.status) {
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text("Loading…", { size: 12, color: "text-faint" }),
          ]);
        }
        if (state.fetchError) {
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text(state.fetchError, { size: 12, color: "status-danger" }),
            ...(state.fetchDetail ? [ui.text(state.fetchDetail, { size: 11, color: "status-danger" })] : []),
            ui.text("Web clients cannot call Brave directly (CORS). Install the server half on this server.", { size: 11, color: "text-faint" }),
          ]);
        }
        const s = state.status!;
        if (!s.configured) {
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text("No admin key set", { size: 12, color: "status-warning" }),
            ui.text("Set BRAVE_ADMIN_KEY for the OpenCode server", { size: 11, color: "text-faint" }),
          ]);
        }
        if (s.error) {
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text(s.error, { size: 11, color: "status-danger" }),
          ]);
        }
        const used = s.cap - s.remaining;
        const tone = s.remaining === 0 ? "danger" : s.remaining <= s.cap * 0.1 ? "warning" : "success";
        return ui.frame(
          { direction: "col", w: "full", px: 10, py: 8, gap: 5 },
          [
            ui.row({ w: "full", align: "center", gap: 6 }, [
              ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted", grow: 1 }),
              ui.badge({ text: s.month, variant: "surface" }),
            ]),
            ui.text(`${s.remaining} left`, { size: 18, weight: "semibold", color: "text-base", tabular: true }),
            ui.progressBar({ value: used, max: s.cap, tone }),
            ui.text(`${used} of ${s.cap} used · est $${s.estimatedCostUsd.toFixed(2)} of $${s.freeAllowanceUsd.toFixed(2)} free`, { size: 11, color: "text-faint" }),
            ui.text(s.dataRefreshedAt ? `Updated ${s.dataRefreshedAt.slice(0, 16).replace("T", " ")} UTC` : `Checked ${s.fetchedAt.slice(0, 16).replace("T", " ")} UTC`, { size: 11, color: "text-faint" }),
          ],
        );
      });
    },
  });
});
