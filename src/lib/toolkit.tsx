import { defineToolkit } from "@assistant-ui/react";
import { DashboardCard } from "../components/dashboard";

// The cards the chat shows for the dashboard tools. The tools themselves come from
// dashboards.tools() and run in /api/chat; here they're `backend` tools with only a renderer.
// Each result is OpenUI Cloud's response, which the card passes to the renderer as is.
const card = {
  type: "backend",
  // In the message, not folded into the tool-call group.
  display: "standalone",
  render: DashboardCard,
} as const;

export default defineToolkit({
  create_dashboard: card,
  edit_dashboard: card,
});
