// Usage analytics with PostHog, off unless NEXT_PUBLIC_POSTHOG_KEY is set at build time. It counts
// what visitors do, never what they write: no autocapture or recordings, which would pick up chat
// messages and dashboard titles, and the home page's ?ask= sentence is masked in URLs.

type PostHog = (typeof import("posthog-js"))["default"];

const KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";

type Events = {
  /** The home sentence's Build button, with the options picked. */
  demo_sentence_built: { metric: string; split: string; range: string };
  /** Any message: typed, a follow-up suggestion, or the home sentence. */
  demo_message_sent: { chars: number; suggestion: boolean };
  /** A dashboard was created, or changed (`edit`), and how long the call took. */
  demo_dashboard_built: { edit: boolean; seconds: number };
  /** A dashboard couldn't be created or changed. */
  demo_dashboard_failed: { edit: boolean; seconds: number };
  /** A dashboard picked from the rail. */
  demo_dashboard_reopened: Record<string, never>;
  /** The connected-data popup. */
  demo_data_viewed: Record<string, never>;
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
    });
    return posthog;
  });
  return client;
}

/** Sends one event. A blocked or failed PostHog never gets in the app's way. */
export function track<Name extends keyof Events>(name: Name, properties: Events[Name]) {
  // Tagged per event, not with posthog.register(): on openui.com the demo shares PostHog's
  // browser storage with the docs, so a registered property would end up on the docs' events too.
  loadAnalytics()
    ?.then((posthog) => posthog.capture(name, { demo: "sales-dashboard", ...properties }))
    .catch(() => {});
}
