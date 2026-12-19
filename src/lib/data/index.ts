import type { DataTool } from "@openuidev/server";
import { salesTools } from "./sales";
import { sqlTools } from "./sql";
import type { Context } from "./tool";

// The tools dashboards load their data from. Each Query() in a dashboard calls one of these
// through /api/interpreter, every time the dashboard is opened, so numbers are always live
// from the Neon sales database. The sales tools have a fixed output; run_sql's depends on its query.
export const dataTools: Record<string, DataTool<Context>> = { ...salesTools, ...sqlTools };
