import type { DataTool } from "@openuidev/server";
import { z } from "zod";
import { asVisitor } from "../visitor";
import { record, toolContext } from "./activity";
import { cacheHas, cached } from "./fetch";

/** What every data tool runs with: the visitor the dashboard is built or opened for. */
export type Context = { userId: string };

/**
 * A data tool. `parameters` describes the arguments for generation; `output` is an example
 * result, so generated dashboards know the shape of the data (static, so defining the tools
 * never calls the network); `run` reads its arguments leniently (see fetch.ts). It runs as the
 * visitor in `context`, so its activity shows in their panel.
 */
export function dataTool(
  description: string,
  parameters: z.ZodObject,
  output: unknown,
  run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
): DataTool<Context> {
  return {
    description,
    parameters: z.toJSONSchema(parameters),
    output,
    execute: (args, context, { signal }) => asVisitor(context.userId, () => run(args ?? {}, signal)),
  };
}

const TTL = 3 * 60_000;

/** Runs a tool's `load` once per arguments every 3 minutes, and logs the call for the activity panel. */
export function cachedRun<T>(name: string, args: Record<string, unknown>, load: () => Promise<T>) {
  const key = `sales:${name}:${JSON.stringify(args)}`;
  // One activity event per tool call; a cache hit runs no SQL, and the panel says so.
  record({ kind: "tool", tool: name, args, cache: cacheHas(key) ? "hit" : "miss" });
  return toolContext.run(name, () => cached(key, TTL, load));
}
