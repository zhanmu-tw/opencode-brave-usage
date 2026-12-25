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
  retryAfterMs: number | null;
  plans: Array<{ id: string; name: string; billingModel: string; billedOn: string[] }>;
  error: string | null;
}

interface BraveState {
  loading: boolean;
  status: BraveStatus | null;
  fetchError: string | null;
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const changed = ctx.CreateSignal();
  const state: BraveState = { loading: true, status: null, fetchError: null };
  const REFRESH_INTERVAL_SECONDS = 5 * 60;
  let retryTask: { cancel(): void } | null = null;

  function formatLocalTime(value: string): string {
    try {
      const date = new Date(value);
      const timestamp = date.getTime();
      if (!Number.isFinite(timestamp)) return value;

      try {
        const I18n = ctx.GetService("I18n");
        const formatted = I18n.Date(timestamp, "monthDayTimeZone");
        if (formatted) return formatted;
      } catch {
        // Older hosts may not expose I18n.Date.
      }

      try {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const formatted = new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
          timeZone,
          timeZoneName: "short",
        }).format(date);
        if (formatted) return formatted;
      } catch {
        // The Rune runtime may not provide browser Intl.
      }
    } catch {
      // Keep the original timestamp if date parsing is unavailable.
    }
    return value;
  }

  function formatRetryDelay(milliseconds: number): string {
    const seconds = Math.max(1, Math.ceil(milliseconds / 1_000));
    if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }

  // The GUI only ever talks to an agent server through the RPC. The key
  // and the Brave call live in the server half, never in the client. The
  // server half must therefore be installed (with the key) on every server
  // the widget should work on: the local service for the desktop app, and
  // the remote agent for the web interface.
  async function tryRpc(options?: { server?: string }): Promise<BraveStatus | null> {
    const res = await Server.RpcAsync("brave-usage", "status", {}, options);
    if (!res.ok || !res.json || typeof res.json !== "object") return null;
    // RPC responses are wrapped as { output: <status> }. Unwrap that, and
    // accept a bare status object too in case the host changes shape.
    const payload = res.json as { output?: unknown };
    const status = payload.output && typeof payload.output === "object"
      ? payload.output as BraveStatus
      : res.json as BraveStatus;
    return status;
  }

  async function doRefresh() {
    // Try the active server first, then every other connected server. The
    // plugin's server half may only be installed on one of them, for
    // example the local service while the active session is on a remote
    // agent. A configured answer wins, including an error, so a Brave failure
    // does not cause additional servers to call Brave unnecessarily.
    const targets: Array<{ server?: string }> = [{}];
    try {
      const Servers = ctx.GetService("Servers");
      const list = Servers.List() as Array<{ key: string }>;
      for (const server of list) {
        if (!targets.some((t) => t.server === server.key)) targets.push({ server: server.key });
      }
    } catch {
      // Servers list unavailable: active server only.
    }
    let unconfigured: BraveStatus | null = null;
    for (const target of targets) {
      try {
        const status = await tryRpc(target);
        if (!status) continue;
        if (status.configured) {
          state.status = status;
          state.fetchError = null;
          state.loading = false;
          if (typeof status.retryAfterMs === "number" && status.retryAfterMs > 0) {
            scheduleRetry(status.retryAfterMs);
          } else {
            cancelRetry();
          }
          changed.Fire();
          return;
        }
        unconfigured ??= status;
      } catch {
        // Try the next server.
      }
    }
    cancelRetry();
    if (unconfigured) {
      state.status = unconfigured;
    } else {
      state.fetchError = "No connected server has the Brave usage plugin";
    }
    state.loading = false;
    changed.Fire();
  }

  let refreshPromise: Promise<void> | null = null;

  function refresh(): Promise<void> {
    // Manual commands and timer ticks must not start overlapping RPC sweeps.
    if (refreshPromise) return refreshPromise;
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  }

  function cancelRetry() {
    retryTask?.cancel();
    retryTask = null;
  }

  function scheduleRetry(delayMs: number) {
    cancelRetry();
    const seconds = Math.max(1, Math.ceil(delayMs / 1_000));
    retryTask = task.delay(seconds, () => {
      retryTask = null;
      void refresh();
    });
  }

  const tick = () => {
    void refresh();
    task.delay(REFRESH_INTERVAL_SECONDS, tick);
  };
  task.spawn(refresh);
  task.delay(REFRESH_INTERVAL_SECONDS, tick);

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
      return view.Memo("brave-usage", `${state.loading}:${state.status?.month}:${state.status?.remaining}:${state.status?.requests}:${state.status?.dataRefreshedAt}:${state.status?.fetchedAt}:${state.status?.retryAfterMs}:${state.fetchError}:${version}`, () => {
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
            ui.text("Install the server half, with the admin key, on this server.", { size: 11, color: "text-faint" }),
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
          const retryAfterMs = typeof s.retryAfterMs === "number" && s.retryAfterMs > 0 ? s.retryAfterMs : null;
          const message = retryAfterMs === null
            ? s.error
            : `${s.error} Retrying in ${formatRetryDelay(retryAfterMs)}.`;
          return ui.frame({ direction: "col", w: "full", px: 10, py: 8, gap: 4 }, [
            ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted" }),
            ui.text(message, { size: 11, color: retryAfterMs === null ? "status-danger" : "status-warning" }),
          ]);
        }
        const used = s.cap - s.remaining;
        const tone = s.remaining === 0 ? "danger" : s.remaining <= s.cap * 0.1 ? "warning" : "success";
        return ui.frame(
          { direction: "col", w: "full", px: 10, py: 8, gap: 5 },
          [
            ui.row({ w: "full", align: "center", gap: 6 }, [
              ui.text("Brave credits", { size: 12, weight: "semibold", color: "text-muted", grow: 1 }),
              ui.badge({ text: s.month, variant: "subtle" }),
            ]),
            ui.text(`${s.remaining} left`, { size: 18, weight: "semibold", color: "text-base", tabular: true }),
            ui.progressBar({ value: used, max: s.cap, tone }),
            ui.text(`${used} of ${s.cap} used · est $${s.estimatedCostUsd.toFixed(2)} of $${s.freeAllowanceUsd.toFixed(2)} free`, { size: 11, color: "text-faint" }),
            ui.text(s.dataRefreshedAt ? `Updated ${formatLocalTime(s.dataRefreshedAt)}` : `Checked ${formatLocalTime(s.fetchedAt)}`, { size: 11, color: "text-faint" }),
          ],
        );
      });
    },
  });
});
