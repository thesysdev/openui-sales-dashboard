// Analytics with PostHog on how people use dashboards: what they build, what they do with one, and
// whether they come back to it. Off unless NEXT_PUBLIC_POSTHOG_KEY is set at build time. It never
// sends what visitors write: no autocapture or recordings, which would pick up chat messages and
// dashboard titles, and the home page's ?ask= sentence is masked in URLs.

import type { Shown } from "./dashboard-usage";

type PostHog = (typeof import("posthog-js"))["default"];

const KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
// The proxy openui.com and OpenDashboards send through, to PostHog's US cloud.
const HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://dgoeivjus9jfp.cloudfront.net";

/** Each is sent as `sales_demo_…`. */
type Events = {
  /** The home sentence's Build button, with the options picked. */
  sentence_built: { metric: string; split: string; range: string };
  /** Any message: typed, a follow-up suggestion, or the home sentence; and the dashboard then open. */
  message_sent: { chars: number; suggestion: boolean; dashboard_id: string | null };
  /** A dashboard was created, or changed (`edit`), and how long the call took. */
  dashboard_built: { edit: boolean; seconds: number };
  /** A dashboard couldn't be created or changed. */
  dashboard_failed: { edit: boolean; seconds: number };
  /** A dashboard on screen with its data, and what it's made of. An edit says what it changed. */
  dashboard_shown: {
    dashboard_id: string;
    how: Shown;
    components: string[];
    filters: string[];
    filter_by: string[];
    tools: string[];
    tables: string[];
    added?: string[];
    removed?: string[];
  };
  /** A filter changed (which one, and the variable it sets), or a table or chart control used. */
  dashboard_interacted: {
    dashboard_id: string;
    action: "filter" | "sort" | "page" | "view";
    filter?: string;
    by?: string;
  };
  /** A dashboard closed: seconds it was visible, controls used, and % of it scrolled into view. */
  dashboard_left: { dashboard_id: string; seconds: number; interactions: number; scrolled: number };
  /** The connected-data popup. */
  data_viewed: Record<string, never>;
};

let client: Promise<PostHog> | undefined;

/** Loads PostHog once, in its own chunk. It sends the page views itself. */
export function loadAnalytics(): Promise<PostHog> | undefined {
  if (!KEY) return undefined;
  client ??= import("posthog-js").then(({ default: posthog }) => {
    posthog.init(KEY, {
      api_host: HOST,
      capture_pageview: "history_change",
      autocapture: false,
      disable_session_recording: true,
      disable_surveys: true,
      mask_personal_data_properties: true,
      custom_personal_data_properties: ["ask"],
      // Tags every event, page views too. Not posthog.register(): on openui.com the demo shares
      // PostHog's browser storage with the docs, so a registered property would tag theirs as well.
      before_send: (event) => {
        if (event) event.properties.app = "sales-demo";
        return event;
      },
    });
    return posthog;
  });
  return client;
}

/** Sends one event. A blocked or failed PostHog never gets in the app's way. */
export function track<Name extends keyof Events>(
  name: Name,
  properties: Events[Name],
  /** The page may be closing, which cancels ordinary requests. */
  { leaving = false } = {},
) {
  loadAnalytics()
    ?.then((posthog) =>
      posthog.capture(
        `sales_demo_${name}`,
        properties,
        leaving ? { transport: "sendBeacon", send_instantly: true } : undefined,
      ),
    )
    .catch(() => {});
}
