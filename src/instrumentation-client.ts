import { loadAnalytics } from "./lib/analytics";

// Next runs this before the page hydrates, so PostHog waits until the browser is idle.
const load = () => void loadAnalytics()?.catch(() => {});

if (typeof window.requestIdleCallback === "function") {
  window.requestIdleCallback(load, { timeout: 5000 });
} else {
  setTimeout(load, 0); // Safari
}
