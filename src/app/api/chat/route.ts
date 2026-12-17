import { createOpenAI } from "@ai-sdk/openai";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  type ToolSet,
  type UIMessage,
} from "ai";
import type { NextRequest } from "next/server";
import { exploreTools } from "../../../lib/agent-tools";
import { baseUrl, dashboards } from "../../../lib/openui";
import { chatPrompt } from "../../../lib/prompt";
import { noVisitor, readVisitorId } from "../../../lib/visitor";

export const runtime = "nodejs";

// The dashboard tools run the build inside this request; give it time to finish.
export const maxDuration = 300;

// The browser keeps the thread and sends it whole, so it decides what the model reads. These keep
// that within what a real chat sends: a long chat with many dashboards is well under the body cap.
const MAX_BODY = 200_000;
const MAX_QUESTION = 2000;
const MAX_MESSAGES = 30;
const ARTIFACT_ID = /^art_[A-Za-z0-9_-]{1,64}$/;
const SESSION_ID = /^[\x21-\x7e]{1,256}$/;

/** The thread to answer: its latest messages, users' and the assistant's only, ending in a question. */
function parseThread(
  raw: string,
): { thread: UIMessage[]; dashboard?: string; sessionId?: string } | { error: string; shape?: unknown } {
  if (raw.length > MAX_BODY) return { error: "This chat is too long to send. Start a new dashboard." };
  let messages: unknown;
  let dashboard: unknown;
  let id: unknown;
  try {
    ({ messages, dashboard, id } = JSON.parse(raw) as { messages?: unknown; dashboard?: unknown; id?: unknown });
  } catch {
    // Not what this app's page sends; most likely a page open from an older version.
  }
  if (!Array.isArray(messages)) return { error: "Reload the page, then send your message again." };
  const thread = (messages as UIMessage[])
    .filter((message) => message?.role === "user" || message?.role === "assistant")
    .slice(-MAX_MESSAGES);
  const question = thread.at(-1);
  const length = Array.isArray(question?.parts)
    ? question.parts.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 0), 0)
    : 0;
  // What a rejected thread looked like, for the server log: its size and its last messages' roles and parts.
  const shape = {
    bytes: raw.length,
    messages: messages.length,
    tail: (messages as UIMessage[]).slice(-3).map((message) => ({
      role: message?.role,
      parts: Array.isArray(message?.parts) ? message.parts.map((part) => part?.type) : typeof message?.parts,
    })),
  };
  if (question?.role !== "user") return { error: "The thread has to end with your message.", shape };
  if (!length || length > MAX_QUESTION) {
    return { error: `Messages can be up to ${MAX_QUESTION} characters.`, shape };
  }
  // The dashboard open beside the chat. Only its id reaches the prompt, and OpenUI Cloud lets the
  // visitor edit only their own dashboards.
  const open = typeof dashboard === "string" && ARTIFACT_ID.test(dashboard) ? dashboard : undefined;
  // The chat's thread ID, which the AI SDK transport sends as `id`. Anything that is not 1 to 256
  // visible ASCII characters is dropped, because a header can't carry it.
  const sessionId = typeof id === "string" && SESSION_ID.test(id) ? id : undefined;
  return { thread, dashboard: open, sessionId };
}

export async function POST(request: NextRequest) {
  const visitor = readVisitorId(request);
  if (!visitor) return noVisitor();
  const apiKey = process.env.THESYS_API_KEY;
  if (!apiKey) throw new Error("Set THESYS_API_KEY in .env.local, then restart.");
  // assistant-ui sends the whole thread; the browser keeps it.
  const parsed = parseThread(await request.text());
  if ("error" in parsed) {
    console.warn(`Rejected a chat request: ${parsed.error}`, JSON.stringify(parsed.shape ?? {}));
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const messages = parsed.thread;
  const system = parsed.dashboard
    ? `${chatPrompt}\n\nOpen beside the chat now: the dashboard with artifact_id ${parsed.dashboard}.`
    : chatPrompt;

  // The chat runs on OpenUI Gateway's Chat Completions API, with the same key as the dashboards.
  // The thread ID goes as the Gateway session ID, so the thread's turns show as one session in
  // the console.
  const gateway = createOpenAI({
    apiKey,
    baseURL: `${baseUrl}/v1/embed`,
    ...(parsed.sessionId ? { headers: { "x-thesys-session-id": parsed.sessionId } } : {}),
  });
  // create_dashboard, edit_dashboard and get_dashboard, as the visitor. Create and edit stream:
  // a first result once the dashboard has an id, so the card opens it building, then the last.
  const dashboardTools = await dashboards.tools(
    { userId: visitor },
    { stream: true, signal: request.signal },
  );
  const tools = { ...exploreTools(visitor), ...oneBuildPerMessage(dashboardTools as unknown as ToolSet) };

  let modelMessages;
  try {
    modelMessages = await convertToModelMessages(messages, { tools });
  } catch {
    return Response.json({ error: "This thread couldn't be read." }, { status: 400 });
  }
  const result = streamText({
    model: gateway.chat(process.env.OPENUI_MODEL || "google/gemini-4-neon"),
    system,
    messages: modelMessages,
    tools,
    // Room to look at the data, ask for a dashboard, then reply.
    stopWhen: stepCountIs(6),
    maxOutputTokens: 6000,
    abortSignal: request.signal,
  });
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream, tools }),
  });
}

/**
 * Each dashboard is a full generation on the API key and anyone can send messages, so one
 * message makes or changes one dashboard; a further create or edit call fails.
 */
function oneBuildPerMessage(tools: ToolSet): ToolSet {
  let builds = 0;
  const capped = (name: string) => {
    const tool = tools[name];
    const execute = tool?.execute;
    if (!execute) return tool;
    const wrapped: typeof execute = (input, options) => {
      if (++builds > 1) {
        throw new Error("One dashboard per message: ask the user to send the next request on its own.");
      }
      return execute(input, options);
    };
    return { ...tool, execute: wrapped };
  };
  return { ...tools, create_dashboard: capped("create_dashboard"), edit_dashboard: capped("edit_dashboard") };
}
