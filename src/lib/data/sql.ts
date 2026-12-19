import { ToolExecutionError } from "@openuidev/server";
import { z } from "zod";
import { query, readOnlyQuery } from "./db";
import { cached } from "./fetch";
import { cachedRun, dataTool } from "./tool";

// A query tool beside the fixed sales tools: the dashboard model writes the SQL, for anything
// those tools don't return. Every visitor reads the same demo database, so there's no per-user
// scope to add; with per-account data, filter by `context` here, never in the model's SQL.

export const querySchema = z.object({
  sql: z
    .string()
    .min(1)
    .max(8_000)
    .describe("One SELECT, or WITH … SELECT, on the retail tables. Reference values as $1, $2, …"),
  params: z
    .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .max(20)
    .optional()
    .describe("The values for $1, $2, … in order"),
});

const SELECT = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(select|with)\b/i;

/** The SQL and params a model sent, checked; trailing semicolons dropped. */
export function readQuery(args: Record<string, unknown>) {
  const parsed = querySchema.safeParse(args);
  if (!parsed.success) {
    throw new ToolExecutionError("Send { sql, params? }: sql is one SELECT, params an array", "invalid_input", 400);
  }
  const sql = parsed.data.sql.trim().replace(/;+\s*$/, "");
  if (!SELECT.test(sql)) throw new ToolExecutionError("Only SELECT queries can run", "invalid_input", 400);
  return { sql, params: parsed.data.params ?? [] };
}

const DESCRIPTION = [
  "Run one read-only SELECT on the Northstar sales database, PostgreSQL 16, for anything the other sales tools don't return. Returns { columns, rows: [{ column: value }], truncated }, at most 5000 rows: truncated is true when there were more.",
  "Tables, in schema retail (on the search path): orders (one per order: order_id, customer_id, placed_at, order_status, payment_status, excluded_test_flag, shipping_region, shipping_state, traffic_source, device_type); order_items (order_item_id, order_id, variant_id, ordered_qty, line_list_amount, line_discount_amount, line_booked_amount, unit_cogs_at_sale); product_variants (variant_id, sku, style_id, size_label, color, list_price); products (style_id, name, brand, category, subcategory); customers (customer_id, is_internal, signup_at, acquisition_channel, home_state); returns (order_item_id, processed_at, returned_qty, product_refund_amount, return_reason, restocked_flag); promotions (promotion_id, code, discount_type, start_at, end_at); order_promotions (order_id, order_item_id, promotion_id, allocated_discount); sales_targets (month_start, scope_type, scope_id, net_sales_target). Query information_schema.columns for the rest.",
  "Pass every value as params and reference it as $1, $2, … instead of writing it into the SQL. Cast date params ($1::date). Name every computed column with AS. Aggregate in the query, always with a date range on placed_at or processed_at: order_items has hundreds of thousands of rows. Group months with to_char(date_trunc('month', placed_at), 'YYYY-MM'). Numbers come back as numbers, dates as YYYY-MM-DD and timestamps as ISO strings.",
].join("\n\n");

export const sqlTools = {
  run_sql: dataTool(
    DESCRIPTION,
    querySchema,
    {
      columns: ["month", "net_sales", "orders"],
      rows: [
        { month: "2026-09", net_sales: 812_345.5, orders: 4_120 },
        { month: "2026-10", net_sales: 845_210.25, orders: 4_302 },
      ],
      truncated: false,
    },
    (args, signal) => {
      const { sql, params } = readQuery(args);
      return cachedRun("run_sql", { sql, params }, () =>
        readOnlyQuery(sql, params, { maxRows: 5_000, signal }),
      );
    },
  ),
};

/** The retail tables with their columns and types, and the days the orders span: for the chat agent. */
export const describeData = () =>
  cached("db:describe", 60 * 60_000, async () => {
    const signal = new AbortController().signal;
    const [columns, [span]] = await Promise.all([
      query<{ table_name: string; column_name: string; data_type: string }>(
        `SELECT table_name, column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'retail' ORDER BY table_name, ordinal_position`,
        [],
        signal,
      ),
      query<{ first: string; last: string }>(
        "SELECT min(placed_at)::date::text AS first, max(placed_at)::date::text AS last FROM retail.orders",
        [],
        signal,
      ),
    ]);
    const tables: Record<string, string[]> = {};
    for (const { table_name, column_name, data_type } of columns) {
      (tables[table_name] ??= []).push(`${column_name} ${data_type}`);
    }
    return { schema: "retail", orders_from: span?.first, orders_to: span?.last, tables };
  });
