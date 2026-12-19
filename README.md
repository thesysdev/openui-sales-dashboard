# Sales Dashboard

A sales dashboard builder for Northstar, a fictional multi-brand retailer. Describe what you want to see ("Show me top products by brand for last quarter") and it builds a live dashboard from a Neon Postgres database: KPIs, charts and tables whose numbers load fresh from the database every time the dashboard opens. Ask for a change in the chat and the same dashboard updates in place.

Built on Next.js, [assistant-ui](https://www.assistant-ui.com) and [OpenUI](https://www.openui.com). Adapted from OpenUI's `assistant-ui-dashboards` example, with its npm/GitHub data tools replaced by SQL-backed sales tools.

## What's in it

- **Home:** a one-sentence builder, "Show me [metric] by [split] for [range]", with a chip per slot and a **Build dashboard** button.
- **Agent view:** three panes.
  - A collapsible icon rail on the left lists your recent dashboards and has **View connected data** at the bottom.
  - The open dashboard fills the centre.
  - The conversation sits on the right and can be collapsed to a **Chat** button.
- **Status notch:** a notch at the top of the dashboard shows "Fetching live data…", "Building your dashboard…", "Updating your dashboard…" and "Loading live data…". When a dashboard settles, it shows how many fewer tokens the dashboard's OpenUI Lang program took than the HTML it renders to.
- **Working state:** while the agent works and no dashboard is open yet, the centre shows a subtle WebGL backdrop of drifting "+" symbols.
- **Follow-ups:** suggested follow-up questions sit above the composer as a card stack that fans out on hover.
- **Connected data:** a full-page popup that browses the database's tables, with an overview page and paged rows.

## Requirements

- Node.js 22.13+ and npm.
- **A Thesys API key** (`THESYS_API_KEY`). It runs the chat model and the dashboard builder through OpenUI Gateway. Create one in the [Thesys Console](https://console.thesys.dev/keys), or run `npm run generate:apiKey`, which writes it to `.env.local`. The default models are paid ([credits](https://www.openui.com/docs/gateway/pricing-credits)). To avoid credits, use [BYOK](https://www.openui.com/docs/gateway/byok) or set the model variables below to a [free model](https://www.openui.com/cloud/gateway/models).
- **A Postgres database with the `retail` schema** (`DATABASE_URL`). The app reads these tables:
  - `orders`, `order_items` and `customers`
  - `products` and `product_variants`
  - `returns` and `promotions`
  - monthly sales targets

  The original runs on Neon with about 100k orders. Ask the person who shared this repo for a connection string, or point it at your own copy of the schema. Queries are parameterized and read-only, are cached for 3 minutes, and time out after 10 seconds. `run_sql` runs the SELECTs the dashboard model writes in a read-only transaction; still give `DATABASE_URL` a read-only role.

## Run

```bash
npm install
cp .env.example .env.local   # then fill in THESYS_API_KEY and DATABASE_URL
npm run dev
```

Open http://localhost:3000.

Optional settings in `.env.local`:

| Variable | What it does | Default |
| --- | --- | --- |
| `OPENUI_MODEL` | Chat model, as a Gateway `provider/model` id | `google/gemini-4-neon` |
| `OPENUI_DASHBOARD_MODEL` | Model that builds dashboards | `anthropic/claude-sonnet-5.5` |
| `OPENUI_FOLLOWUPS_MODEL` | Model that writes follow-up suggestions | `OPENUI_MODEL` |
| `NEXT_PUBLIC_BASE_PATH` | Path the app is served under, such as `/demo/sales-dashboard`, read at build time | the root |
| `THESYS_BASE_URL` | Another OpenUI Cloud deployment | `https://api.thesys.dev` |
| `NEXT_PUBLIC_POSTHOG_KEY` | PostHog project key, read at build time. Turns on usage analytics | off |
| `NEXT_PUBLIC_POSTHOG_HOST` | PostHog address, such as `https://eu.i.posthog.com` for an EU project | OpenUI's proxy to PostHog's US cloud |

Try:

- "Show me top products by brand for last quarter."
- "Net sales vs target by region for last month."
- "Returns by brand for last year."
- With a dashboard open: "Add a 6-month trend by region."

## How it works

```
browser (assistant-ui)               /api/chat (AI SDK)                       OpenUI Cloud
Thread ──messages──────────────────► streamText, tools from dashboards.tools()
                                     model calls create_dashboard ─execute──► dashboards.create()
                                     ◄─ result: a sentence + the dashboard's reference ─┘
card (the tool's render) ◄─────────── streamed with the reply
  opens the panel ─► LiveArtifactRenderer streams the dashboard by its reference
                     Query() ─► /api/interpreter ─► SQL sales tools ─► Postgres (retail schema)
```

1. The chat sends the thread to `/api/chat`. That route streams a reply from OpenUI Gateway with the tools from `dashboards.tools()` (`create_dashboard`, `edit_dashboard`, `get_dashboard`), plus `describe_data` and `query_data`, two read-only tools the chat model uses to look at the data before it asks for a dashboard. The tools' descriptions carry the rules for using them, so the system prompt (`src/lib/prompt.ts`) only describes the app.
2. The chat model writes the dashboard's prompt as intent: what the user wants to see, for whom, and which tables hold it. The dashboard model, which never sees the chat, works out the queries, ranges and filters. It learns the business from `instructions` in `src/lib/openui.ts`: units, what counts as net sales, the data's date span.
3. `create_dashboard` runs `dashboards.create()` with `{ stream: true }`, so the dashboard shows while it's being built. The tool streams "Started…" as soon as the dashboard has an id, and "Created…" or "Couldn't…" once it's saved or failed. The model reads the last one. The build runs inside the chat request until the dashboard is saved, so `/api/chat` sets `maxDuration = 300` to give it time to finish.
4. The tool's card appears in the chat and opens the dashboard in the centre pane. Until the dashboard starts streaming, `LiveArtifactRenderer` says what the build is doing, such as "Reading your data". Then it streams the dashboard as it's generated.
5. The dashboard loads its numbers with `Query()` calls. Each one goes to `/api/interpreter`, which runs the matching data tool against the database: a fixed-output sales tool in `src/lib/data/sales.ts`, or `run_sql` (`src/lib/data/sql.ts`), which runs a SELECT the dashboard model wrote, read-only and capped at 5000 rows.
6. For a change, the model calls `edit_dashboard` with the dashboard's id, and the notch shows "Updating your dashboard…" until the new version is in.

OpenUI Cloud stores each dashboard's definition, not its data. Numbers reach the browser only through `/api/interpreter`, from your server. Chats are kept in the browser's `localStorage`, with the chat each dashboard was made in, so picking a dashboard in the rail opens its chat.

## Analytics

With `NEXT_PUBLIC_POSTHOG_KEY` set, the app tells PostHog how people use their dashboards. `src/lib/analytics.ts` lists every event.

| Event | What it tells you |
| --- | --- |
| `sales_demo_dashboard_shown` | What people build and come back to: its components, filters, data tools and tables, and whether it was just built, edited, reopened or refreshed. An edit lists what it added and removed |
| `sales_demo_dashboard_interacted` | What they do with it: filter (and by what), sort, page through a table, switch a chart's view |
| `sales_demo_dashboard_left` | How closely they read it: seconds it was visible, controls used, and how far down they got |

These carry a `dashboard_id`, so you can follow one dashboard from its build to its last visit. The rest cover getting there: a sentence built, a message sent, a build done or failed, and the connected data viewed. Everything, page views too, has `app: "sales-demo"`.

It sends names and counts, not what people type, dashboard titles or numbers. Session recording and autocapture are off. Without the key, PostHog isn't loaded.

## Files

| File | Purpose |
| --- | --- |
| `src/lib/data/sales.ts`, `db.ts` | SQL-backed sales tools with a fixed output: KPIs, trends, breakdowns, top products, returns, targets vs actuals, customers, promotions |
| `src/lib/data/sql.ts` | `run_sql`, a read-only query tool for anything the sales tools don't return |
| `src/lib/agent-tools.ts` | `describe_data` and `query_data`, read-only tools for the chat model |
| `src/lib/openui.ts` | `OpenUIClient`, the dashboard definition with the business `instructions`, and the base URL |
| `src/lib/visitor.ts`, `src/proxy.ts` | Each browser's anonymous visitor id, which owns its dashboards |
| `src/lib/analytics.ts`, `src/instrumentation-client.ts` | PostHog analytics: the events, and loading it when the browser is idle |
| `src/lib/dashboard-usage.ts` | What people do with an open dashboard, for the analytics |
| `src/lib/base-path.ts` | The base path, for hand-written URLs |
| `src/lib/toolkit.tsx` | The chat cards for `create_dashboard` and `edit_dashboard` |
| `src/lib/prompt.ts` | The chat model's system prompt: who the users are, and the app's rules |
| `src/app/page.tsx`, `src/components/home-sentence.tsx` | Home page and the sentence builder |
| `src/components/app.tsx` | Runtime, providers, and the three-pane layout |
| `src/components/dashboard.tsx` | Chat card, dashboard panel and status notch |
| `src/components/dashboard-sidebar.tsx` | Icon rail of recent dashboards |
| `src/components/notch.tsx`, `shader-backdrop.tsx` | Status notch and the working-state backdrop |
| `src/components/database-view.tsx` | Connected-data popup |
| `src/app/api/token-savings/route.ts` | Token count of OpenUI Lang vs rendered HTML |
| `src/app/api/followups/route.ts` | Follow-up suggestions |

`npm run generate` builds the component spec in `src/generated/` (ignored) before `dev` and `build`.

## Before deploying

The app binds to loopback. Each browser gets an anonymous visitor id in a cookie, which keeps visitors' dashboards apart but doesn't prove who anyone is. To put it on the internet:

- Add [authentication](https://www.openui.com/docs/gateway/authentication), and use the signed-in user's id in place of the visitor id (`src/lib/visitor.ts`).
- Add rate limits to the API routes.
- Use a read-only database role for `DATABASE_URL`.
