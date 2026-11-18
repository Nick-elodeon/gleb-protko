import { handleIntent, preflight } from "@/lib/tracking/endpoints";

/** M6-1: GP Track — a click on WhatsApp / Telegram / tel: / Altegio, or a landing with a source. Public; CORS by `tracking_sites`. */
export async function POST(req: Request): Promise<Response> {
  try { return await handleIntent(req); } catch (e) { console.error("[t/intent]", (e as Error).name); return new Response(JSON.stringify({ error: "server error" }), { status: 500, headers: { "content-type": "application/json" } }); }
}
export async function OPTIONS(req: Request): Promise<Response> {
  return preflight(req);
}
