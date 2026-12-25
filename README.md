# opencode-brave-usage

Shows Brave Search API credits left in OpenCode Desktop, above the
sessions list (`sidebar.section` slot).

## Install

```sh
opencode plugin add opencode-brave-usage
```

Or add it to `opencode.json(c)` directly:

```jsonc
"plugins": [
  {
    "package": "opencode-brave-usage",
    "options": {
      "adminKey": "bsk_admin_live_REPLACE_ME",
      "monthlyCap": 1000,
      "freeAllowanceUsd": 5
    }
  }
]
```

## Configure the key

Replace `bsk_admin_live_REPLACE_ME` with a real admin key (scope
`usage:read`, from the Brave dashboard's Admin keys page). A search API key
will not work here, and an admin key cannot search.

Alternatively set `BRAVE_ADMIN_KEY` in the environment of the OpenCode
server; the env var takes precedence over the config option.

The plugin re-reads the config file on every check, so adding the key does
not need a server restart. The card shows "No admin key set" until a real
key is configured.

## Credits, honestly

Brave's Admin API reports usage only. There is no balance or remaining
credits endpoint, so "credits left" is derived:

- `remaining = monthlyCap - requests used this month` (default cap 1000,
  the $5 free monthly allowance at $5 per 1,000 Search requests)
- cost shown is an estimate from published pricing, not a Brave figure

Set `monthlyCap` to whatever request allowance you actually want tracked.

## How it works

- **Server half** (`src/index.ts`): registers an RPC, `brave-usage.status`.
  It calls `GET https://api.search.brave.com/admin/v1/usage` for the current
  UTC month and aggregates requests / queries / tokens. Cached for 5 minutes
  (Brave's polling guidance).
- **GUI half** (`gui/init.ts`): renders a transparent card in the sidebar,
  above the built-in session list. Polls every 5 minutes, or on demand via
  the **Brave: refresh credits** command. It only ever talks to an agent
  server through the RPC, never to Brave directly, so the server half (with
  the key) must be installed on every server the widget should work on:
  the local service for the desktop app, and the remote agent for the web
  interface. It tries the active server first, then every other connected
  server.

## Develop

```sh
bun install
bun test
bunx tsc --noEmit
```

Publishing is handled by GitHub Actions. Add an npm automation token as the
`NPM_TOKEN` repository secret, then push a `v*` tag, such as `v0.1.0`. The
workflow runs the tests and typecheck before `npm publish --access public`.
The `files` field ships only `src/`, `gui/`, `package.json`, `README.md` and
`LICENSE`.
