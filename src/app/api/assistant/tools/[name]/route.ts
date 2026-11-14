import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { runTool, toolDefs, runAssistant } from "@/lib/assistant";

/**
 * Server tools for the ElevenLabs voice agent ("Джарвис").
 * Configure each tool in ElevenLabs as a webhook:
 *   POST {APP_URL}/api/assistant/tools/<name>   header: x-assistant-secret: <ASSISTANT_TOOL_SECRET>
 * Special name "ask" runs the full assistant on { "text": "..." }.
 */
function authorized(req: Request) {
  const secret = env().ASSISTANT_TOOL_SECRET;
  const got = req.headers.get("x-assistant-secret") ?? "";
  if (!secret) return false;
  // Hash both sides: equal-length buffers regardless of input bytes (no RangeError on non-ASCII).
  return timingSafeEqual(createHash("sha256").update(got).digest(), createHash("sha256").update(secret).digest());
}

export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { name } = await params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const chatId = env().TELEGRAM_ALLOWED_CHAT_IDS.split(",")[0]?.trim() || null;
  try {
    if (name === "ask") return Response.json({ answer: await runAssistant(String(body.text ?? ""), { chatId }) });
    if (!toolDefs.some((t) => t.name === name)) return Response.json({ error: "unknown tool" }, { status: 404 });
    const out = await runTool(name, body, { chatId });
    let result: unknown = out;
    try { result = JSON.parse(out); } catch { /* plain text */ }
    return Response.json({ result });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  return Response.json({ tools: toolDefs });
}
