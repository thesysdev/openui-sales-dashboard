import { tool } from "ai";
import { z } from "zod";
import { toolContext } from "./data/activity";
import { readOnlyQuery } from "./data/db";
import { describeData, querySchema, readQuery } from "./data/sql";
import { asVisitor } from "./visitor";

// Read-only tools for the chat model alone, so it knows the data before it asks for a dashboard:
// the table list, and a small query to check names and values. Dashboards don't get these; they
// have run_sql, and the dashboard model explores on its own.
export function exploreTools(visitor: string) {
  return {
    describe_data: tool({
      description:
        "List the sales database's tables with their columns and types, and the first and last day with orders. Use it before asking for a dashboard on data you haven't seen in this chat.",
      inputSchema: z.object({}),
      execute: () => asVisitor(visitor, describeData),
    }),
    query_data: tool({
      description:
        "Run one small read-only SELECT on the sales database (PostgreSQL, schema retail) to check what the data holds before asking for a dashboard, such as which brands, regions or return reasons exist, or whether a column is filled. At most 20 rows. Pass values as params ($1, $2, …). Don't quote its numbers to the user: dashboards show the numbers.",
      inputSchema: querySchema,
      execute: (args, { abortSignal }) => {
        const { sql, params } = readQuery(args);
        const signal = abortSignal ?? new AbortController().signal;
        return asVisitor(visitor, () =>
          toolContext.run("query_data", () => readOnlyQuery(sql, params, { maxRows: 20, signal })),
        );
      },
    }),
  };
}
