import { neon } from "@neondatabase/serverless";
import { ToolExecutionError } from "@openuidev/server";
import { record, toolContext } from "./activity";
import { cached, int, text } from "./fetch";

// Querying the Neon sales database (schema `retail`). Every data tool goes through `query`,
// which parameterizes, times out after 10 seconds, and stops when the dashboard's request ends.

const TIMEOUT_MS = 10_000;

export async function query<T = Record<string, unknown>>(
  sqlText: string,
  params: unknown[],
  signal: AbortSignal,
): Promise<T[]> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new ToolExecutionError("DATABASE_URL is not set", "misconfigured", 500);
  }
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const sql = neon(url, { fetchOptions: { signal: AbortSignal.any([signal, timeout]) } });
  const started = Date.now();
  const event = {
    kind: "sql" as const,
    tool: toolContext.getStore(),
    sql: sqlText.replace(/\s+/g, " ").trim(),
    params,
  };
  try {
    const rows = (await sql.query(sqlText, params)) as T[];
    record({ ...event, rows: rows.length, ms: Date.now() - started });
    return rows;
  } catch (error) {
    // Database errors can name its internals, so the server log keeps them and the browser (the
    // dashboard and the activity strip) gets a plain message.
    record({ ...event, ms: Date.now() - started, error: timeout.aborted ? "timed out" : "failed" });
    if (timeout.aborted) {
      throw new ToolExecutionError("The sales database didn't answer in time", "upstream_unavailable", 504);
    }
    if (signal.aborted) throw error;
    console.error("Sales database query failed", error);
    throw new ToolExecutionError("The sales database couldn't run this query", "upstream_error", 502);
  }
}

// Postgres type ids the read-only query converts, so results are JSON a dashboard can chart.
const NUMBER_TYPES = new Set([20, 21, 23, 26, 700, 701, 1700]); // int8, int2, int4, oid, float4, float8, numeric
const BOOL = 16;
const JSON_TYPES = new Set([114, 3802]);
const TIMESTAMP = 1114;
const TIMESTAMPTZ = 1184;

/** A column's text value as JSON: numbers as numbers, timestamps as ISO strings, dates as YYYY-MM-DD. */
function toJson(value: unknown, type: number): unknown {
  if (typeof value !== "string") return value;
  if (NUMBER_TYPES.has(type)) return Number(value);
  if (type === BOOL) return value === "t";
  if (JSON_TYPES.has(type)) return JSON.parse(value);
  if (type === TIMESTAMP) return `${value.replace(" ", "T")}Z`;
  if (type === TIMESTAMPTZ) return new Date(value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")).toISOString();
  return value;
}

/** Every value as Postgres sends it; toJson converts it by the column's type. */
const rawTypes = { getTypeParser: () => (value: string) => value };

/**
 * Runs one SELECT written by a model: in a READ ONLY transaction, with an 8-second statement
 * timeout, at most `maxRows` rows (`truncated` says when there were more). Postgres errors go back
 * as "SQL error: …", which the model can fix; nothing else about the database does.
 */
export async function readOnlyQuery(
  sqlText: string,
  params: unknown[],
  { maxRows, signal }: { maxRows: number; signal: AbortSignal },
): Promise<{ columns: string[]; rows: Record<string, unknown>[]; truncated: boolean }> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new ToolExecutionError("DATABASE_URL is not set", "misconfigured", 500);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const sql = neon(url, { fullResults: true, fetchOptions: { signal: AbortSignal.any([signal, timeout]) } });
  // Wrapping the SELECT keeps it to one statement and caps its rows in the database.
  const wrapped = `SELECT * FROM (${sqlText}\n) AS q LIMIT ${maxRows + 1}`;
  const started = Date.now();
  const event = { kind: "sql" as const, tool: toolContext.getStore(), sql: sqlText.replace(/\s+/g, " ").trim(), params };
  try {
    const results = await sql.transaction(
      [
        sql.query("SET LOCAL statement_timeout = 8000"),
        sql.query("SET LOCAL search_path TO retail"),
        // Neon reads `types` per query, not per transaction.
        sql.query(wrapped, params, { types: rawTypes }),
      ],
      { readOnly: true, fullResults: true },
    );
    const { fields, rows } = results[2]!;
    record({ ...event, rows: rows.length, ms: Date.now() - started });
    const columns = fields.map((field) => field.name);
    const typed = rows.slice(0, maxRows).map((row) =>
      Object.fromEntries(
        fields.map((field) => [field.name, toJson(row[field.name], field.dataTypeID)]),
      ),
    );
    return { columns, rows: typed, truncated: rows.length > maxRows };
  } catch (error) {
    record({ ...event, ms: Date.now() - started, error: timeout.aborted ? "timed out" : "failed" });
    if (timeout.aborted) {
      throw new ToolExecutionError("The sales database didn't answer in time", "upstream_unavailable", 504);
    }
    if (signal.aborted) throw error;
    // A Postgres error (it has a SQLSTATE code) is about the query; anything else is ours to log.
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolExecutionError(`SQL error: ${message}`, "invalid_query", 400);
    }
    console.error("Sales database query failed", error);
    throw new ToolExecutionError("The sales database couldn't run this query", "upstream_error", 502);
  }
}

// Orders that count as sales: completed, payment captured, not test orders, not internal
// customers. Cancelled and voided orders are excluded everywhere.
export const SALES_WHERE = `o.order_status = 'completed' AND o.payment_status = 'captured'
  AND NOT o.excluded_test_flag AND NOT c.is_internal`;

export const ORDERS_JOIN = `retail.orders o
  JOIN retail.customers c ON c.customer_id = o.customer_id
  JOIN retail.order_items oi ON oi.order_id = o.order_id`;

export const PRODUCTS_JOIN = `
  JOIN retail.product_variants v ON v.variant_id = oi.variant_id
  JOIN retail.products p ON p.style_id = v.style_id`;

export const RETURNS_JOIN = `retail.returns r
  JOIN retail.order_items oi ON oi.order_item_id = r.order_item_id
  JOIN retail.orders o ON o.order_id = oi.order_id
  JOIN retail.customers c ON c.customer_id = o.customer_id`;

/** Dollar aggregate as a JS number, rounded to cents. */
export const money = (expr: string) => `coalesce(round(sum(${expr})::numeric, 2), 0)::float8`;

/** The dimensions breakdowns and series can group by. */
export const DIMENSIONS = {
  region: { sql: "o.shipping_region", products: false },
  state: { sql: "coalesce(o.shipping_state, 'Unknown')", products: false },
  category: { sql: "p.category", products: true },
  subcategory: { sql: "p.subcategory", products: true },
  brand: { sql: "p.brand", products: true },
  channel: { sql: "coalesce(o.traffic_source, 'unknown')", products: false },
  device: { sql: "coalesce(o.device_type, 'unknown')", products: false },
} as const;

export type Dimension = keyof typeof DIMENSIONS;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The first and last day with orders (YYYY-MM-DD), and the end of the last whole month,
 * checked once an hour. Date ranges count back from these, not from today: if the data stops
 * growing, dashboards keep showing its latest months instead of running out of data.
 */
export const dataDays = () =>
  cached("db:days", 60 * 60_000, async () => {
    // Shared by every request in the hour, so it isn't tied to the one that loads it.
    const [row] = await query<{ first: string | null; last: string | null }>(
      "SELECT min(placed_at)::date::text AS first, max(placed_at)::date::text AS last FROM retail.orders",
      [],
      new AbortController().signal,
    );
    const today = day(new Date());
    const first = row?.first ?? today;
    const last = row?.last ?? today;
    return { first, last, monthEnd: lastMonthEnd(first, last) };
  });

/**
 * The last day of the last whole month with data: `last` when it ends its month, otherwise the
 * end of the month before, so monthly series don't end in a few days' stub. `last` when the data
 * doesn't span a whole month.
 */
function lastMonthEnd(first: string, last: string): string {
  const date = new Date(`${last}T00:00:00Z`);
  if (new Date(date.getTime() + 86_400_000).getUTCDate() === 1) return last;
  const end = day(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 0)));
  return end >= first ? end : last;
}

/**
 * A lenient date range within the data: explicit `from`/`to` (YYYY-MM-DD) when given,
 * otherwise `defaultMonths` back from `to`. With `wholeMonths`, for monthly series, it's that
 * many whole months up to the last whole month. The tools no longer offer `months`, but
 * dashboards saved before still pass it, so it's still read (clamped to 1–24).
 */
export async function dateRange(
  args: Record<string, unknown>,
  defaultMonths = 6,
  { wholeMonths = false } = {},
): Promise<{ from: string; to: string }> {
  const { first, last, monthEnd } = await dataDays();
  let to = ISO_DAY.test(text(args.to)) ? text(args.to) : wholeMonths ? monthEnd : last;
  if (to > last) to = last;
  let from: string;
  if (ISO_DAY.test(text(args.from))) {
    from = text(args.from);
  } else {
    const months = int(args.months, defaultMonths, 1, 24);
    const start = new Date(`${to}T00:00:00Z`);
    if (wholeMonths) {
      from = day(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - months + 1, 1)));
    } else {
      start.setUTCMonth(start.getUTCMonth() - months);
      start.setUTCDate(start.getUTCDate() + 1);
      from = day(start);
    }
  }
  if (from > to) [from, to] = [to, from];
  // A range that reaches past the data is cut to it.
  if (to > last) to = last;
  if (from < first) from = first;
  if (from > to) from = to;
  return { from, to };
}

/** The range of the same length immediately before `from`. */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const prevEnd = new Date(start.getTime() - 86_400_000);
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * 86_400_000);
  return { from: day(prevStart), to: day(prevEnd) };
}

export function changePct(current: number, previous: number): number {
  if (!previous) return 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export const round2 = (value: number) => Math.round(value * 100) / 100;
export const pct = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 1000) / 10 : 0;
