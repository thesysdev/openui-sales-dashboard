import { promptOptions } from "@openuidev/dashboard-library";
import { OpenUIClient } from "@openuidev/server";
import spec from "../generated/spec.json";
import { dataTools } from "./data";
import type { Context } from "./data/tool";

// OpenUI Cloud, or your own deployment of it, such as a local stack at http://localhost:3102.
export const baseUrl = (process.env.THESYS_BASE_URL || "https://api.thesys.dev").replace(
  /\/+$/,
  "",
);

// Reads THESYS_API_KEY when it makes a request.
export const openui = new OpenUIClient({ baseUrl });

// One definition for every dashboard: the components it's built from, the model that builds
// it, where its data comes from (our sales data tools over the Neon database), and what that
// model should know about the business. Its interpreter runs those tools for the browser.
// Dashboards belong to the visitor in the context (src/lib/visitor.ts), so each visitor lists,
// opens and edits only their own.
export const dashboards = openui.defineDashboard<Context>({
  // The specification `npm run generate` writes from src/library.ts, so the server never loads
  // the React components the browser renders with.
  library: spec,
  model: process.env.OPENUI_DASHBOARD_MODEL || "anthropic/claude-sonnet-5.5",
  tools: dataTools,
  reasoningEffort: "low",
  // The business: who reads the dashboards, its terms, units and calendar. The dashboard model
  // sees this with every build and edit, and never sees the chat.
  instructions: [
    "Northstar is a US multi-brand retailer of apparel, footwear and accessories. Its merchandising, sales and leadership teams read these dashboards.",
    "Merchandising watches sell-through by brand, category and product, discount depth, and returns and their reasons. Sales watches net sales against target by region and channel, orders and average order value. Leadership watches the trend against target and the prior period, and which brands and regions drive the change.",
    "Money is in US dollars, as decimals (not cents).",
    "Net sales is revenue after discounts and before refunds: order_items.line_booked_amount. An order counts as a sale only when it is completed (order_status 'completed') with payment captured (payment_status 'captured'), is not a test order (excluded_test_flag) and is not from an internal customer (customers.is_internal). The get_* tools already apply this; with run_sql, apply it yourself.",
    "Refunds count on the day the return was processed (returns.processed_at), not the order date. Return rate is returned units over units sold.",
    "A new customer is placing their first-ever order (orders.customer_order_number = 1, the same day as customers.first_ever_order_at); every later order is from a returning customer.",
    "Orders run from 2024-11-01 to the latest order, which can be days or weeks before today. Count relative ranges such as \"last 6 months\" back from the last day with orders, not from today, and end monthly series at the last whole month.",
    "Brands: Northstar, Northstar Footwear, Northstar Studio, N. Active, North & Co., Weekend Supply. Regions: West, South, Midwest, Northeast. Weeks start on Monday.",
  ].join("\n"),
  // How to build: the dashboard library's examples and rules, by name. Its whole `promptOptions`
  // also carries `bindings`, which OpenUI Cloud refuses.
  promptOptions: {
    preamble: promptOptions.preamble,
    examples: promptOptions.examples,
    additionalRules: [
      ...(promptOptions.additionalRules ?? []),
      "Build the whole dashboard the request implies, not only what it names: answer the question and the next two its reader would ask. Lead with KPIs against the previous period, then the trend over time, the main breakdowns (by region, brand, category or channel, as fit) and a detail table, using more than one data tool where they add context.",
      "Give dashboards over a period a date filter, opened on the period asked about, or on all the data when none is asked about.",
    ],
  },
});
