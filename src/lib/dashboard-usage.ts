import type { ElementNode, ParseResult } from "@openuidev/react-lang";
import { track } from "./analytics";
import { TABLES } from "./tables";

// What people do with one open dashboard, for PostHog: what it's made of, the filters and tables
// they work, how far they scroll and how long they look. Everything is read from the dashboard's
// program by name (components, filters, data tools, tables), never its text or its numbers.

/** How a dashboard came on screen. */
export type Shown = "built" | "edited" | "reopened" | "refreshed";

// They only arrange the others.
const LAYOUT = new Set(["Dashboard", "FilterBar", "Section", "Row", "Card", "Kpis"]);

/** Every component in the program, outermost first. */
function elements(value: unknown, found: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(value)) value.forEach((item) => elements(item, found));
  else if (value && typeof value === "object") {
    if ("type" in value && value.type === "element") found.push(value as ElementNode);
    Object.values(value).forEach((item) => elements(item, found));
  }
  return found;
}

const unique = (names: string[]) => [...new Set(names)].sort();

const isFilter = (element: ElementNode) =>
  /Filter$|^PeriodPicker$|^CompareToggle$/.test(element.typeName);

/** The $variable a filter sets, such as $region. */
const boundTo = (filter: ElementNode) =>
  (filter.props.value as { k?: string; n?: string } | null | undefined)?.n;

const withoutDollar = (name: string) => name.replace(/^\$/, "");

/** The names `to` has more of than `from`: a second SelectFilter counts, as one. */
const gained = (from: string[], to: string[]) => {
  const count = (names: string[], name: string) => names.filter((other) => other === name).length;
  return unique(to).filter((name) => count(to, name) > count(from, name));
};

/** What a dashboard is made of. `parts` has a name for each component, so one can repeat. */
function makeupOf(result: ParseResult) {
  const parts = elements(result.root).filter(({ typeName }) => !LAYOUT.has(typeName));
  const filters = parts.filter(isFilter);
  const queries = result.queryStatements.map(({ toolAST, argsAST }) => ({
    // A script the dashboard was generated with has a name of its own; the data tools don't.
    tool:
      toolAST?.k === "Str" && /^(get_\w+|run_sql)$/.test(toolAST.v) ? toolAST.v : "script",
    args: JSON.stringify(argsAST),
  }));
  return {
    parts: parts.map(({ typeName }) => typeName),
    components: unique(
      parts.filter((element) => !isFilter(element)).map(({ typeName }) => typeName),
    ),
    filters: unique(filters.map(({ typeName }) => typeName)),
    filter_by: unique(filters.flatMap((filter) => withoutDollar(boundTo(filter) ?? "") || [])),
    tools: unique(queries.map(({ tool }) => tool)),
    // The tables its run_sql queries read. The other tools' names say what they read.
    tables: TABLES.filter((table) =>
      queries.some(({ tool, args }) => tool === "run_sql" && new RegExp(`\\b${table}\\b`).test(args)),
    ),
  };
}

const valueOf = (field: unknown) =>
  JSON.stringify(
    field && typeof field === "object" && "componentType" in field && "value" in field
      ? field.value
      : field,
  );

/** Follows one dashboard panel, from when it opens until it closes. */
export function followDashboard(how: Shown) {
  let id: string | null = null;
  let program: ParseResult | null = null;
  let shownParts: string[] | null = null;
  let fresh = true;
  let state: Record<string, unknown> = {};
  const changing = new Map<string, number>();
  let interactions = 0;
  let page: Element | null = null;
  let depth = 0;
  let seconds = 0;
  let visibleSince: number | null = null;

  const interacted = (action: "filter" | "sort" | "page" | "view", filter?: string, by?: string) => {
    if (!id) return;
    interactions += 1;
    track("dashboard_interacted", { dashboard_id: id, action, filter, by });
  };

  const pause = () => {
    if (visibleSince !== null) seconds += (Date.now() - visibleSince) / 1000;
    visibleSince = null;
  };
  const resume = () => {
    if (id) visibleSince ??= Date.now();
  };

  /** What's above the page's lower edge has been in view. */
  const look = () => {
    if (page) depth = Math.max(depth, page.scrollTop + page.clientHeight);
  };

  return {
    parsed(result: ParseResult | null) {
      program = result;
    },

    /** A build or an edit is coming in, so what settles next is a new version. */
    streaming() {
      fresh = true;
    },

    /**
     * The dashboard and its data are on screen, in `scroller`. Filtering settles it again, which
     * doesn't count.
     */
    settled(artifactId: string, scroller: Element | null) {
      if (!fresh || !program?.root) return;
      fresh = false;
      const before = shownParts;
      const { parts, ...makeup } = makeupOf(program);
      id = artifactId;
      page = scroller;
      shownParts = parts;
      track("dashboard_shown", {
        dashboard_id: id,
        // This panel showed a version already, so this one is a change to it.
        how: before ? "edited" : how,
        ...makeup,
        ...(before && { added: gained(before, parts), removed: gained(parts, before) }),
      });
      if (!document.hidden) resume();
    },

    /** The filters' state. Typing in a search filter counts once, when it stops. */
    stateChanged(next: Record<string, unknown>) {
      const before = { ...program?.stateDeclarations, ...state };
      state = next;
      for (const name of Object.keys(next)) {
        if (valueOf(next[name]) === valueOf(before[name])) continue;
        window.clearTimeout(changing.get(name));
        changing.set(
          name,
          window.setTimeout(() => {
            changing.delete(name);
            const filter = elements(program?.root).find(
              (element) => isFilter(element) && boundTo(element) === name,
            );
            interacted("filter", filter?.typeName, filter && withoutDollar(name));
          }, 800),
        );
      }
    },

    /** Table and chart controls keep their state to themselves, so these go by the button. */
    clicked(target: EventTarget) {
      const button = target instanceof Element ? target.closest("button") : null;
      if (!button) return;
      if (button.closest("th, .openui-dashboard-sort-toggle")) interacted("sort");
      else if (button.matches("[class*='openui-dashboard-pager']")) interacted("page");
      else if (button.closest(".openui-dashboard-segmented-sm")) interacted("view");
    },

    /** Something scrolled: the dashboard, or a table or chart inside it, which changes nothing. */
    scrolled: look,

    pause,
    resume,

    /** The panel is closing, or the page is. The dashboard still has to be on it, to be measured. */
    left() {
      pause();
      look();
      changing.forEach((timer) => window.clearTimeout(timer));
      changing.clear();
      if (!id || !page) return;
      const scrolled = Math.min(100, Math.round((depth / page.scrollHeight) * 100));
      track(
        "dashboard_left",
        { dashboard_id: id, seconds: Math.round(seconds), interactions, scrolled },
        { leaving: true },
      );
      seconds = 0;
      interactions = 0;
    },
  };
}
