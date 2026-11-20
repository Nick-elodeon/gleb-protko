import { env } from "@/lib/env";
import { authorized, rateLimited } from "@/lib/assistant-webhook";
import { runTool, toolDefs, runAssistant, userForChat, READ_TOOLS } from "@/lib/assistant";

/**
 * Server tools for the ElevenLabs voice agent ("Джарвис").
 * Configure each tool in ElevenLabs as a webhook:
 *   POST {APP_URL}/api/assistant/tools/<name>   header: x-assistant-secret: <ASSISTANT_TOOL_SECRET>
 * Special name "ask" runs the full assistant on { "text": "..." }.
 *
 * S6 (03-spec §8): the webhook only READS (`get_stats`, `list_upcoming`; nothing that writes, publishes or sends), at most
 * `MAX_PER_MINUTE` calls a minute, and it acts with the rights of the owner linked to the allowed chat (without a linked user — no money
 * at all). Rotation of the secret without a break: put «new,old» into ASSISTANT_TOOL_SECRET, switch ElevenLabs, then remove «old».
 */
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (await rateLimited()) return Response.json({ error: "too many requests" }, { status: 429 });
  const { name } = await params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const chatId = env().TELEGRAM_ALLOWED_CHAT_IDS.split(",")[0]?.trim() || null;
  const user = chatId ? await userForChat(chatId) : null;
  const ctx = { chatId, userId: user?.active ? user.id : null, readOnly: true };
  try {
    if (name === "ask") return Response.json({ answer: await runAssistant(String(body.text ?? "").slice(0, 2000), ctx) });
    if (!toolDefs.some((t) => t.name === name)) return Response.json({ error: "unknown tool" }, { status: 404 });
    const out = await runTool(name, body, ctx);
    let result: unknown = out;
    try { result = JSON.parse(out); } catch { /* plain text */ }
    return Response.json({ result });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  return Response.json({ tools: toolDefs.filter((t) => READ_TOOLS.has(t.name)) });
}
