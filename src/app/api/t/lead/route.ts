import { handleLead, preflight } from "@/lib/tracking/endpoints";

/** M6-1: a site form sends the lead straight to the panel (contact, consents, touches, deal, task, attribution in one transaction). */
export async function POST(req: Request): Promise<Response> {
  try { return await handleLead(req); } catch (e) { console.error("[t/lead]", (e as Error).name); return new Response(JSON.stringify({ error: "server error" }), { status: 500, headers: { "content-type": "application/json" } }); }
}
export async function OPTIONS(req: Request): Promise<Response> {
  return preflight(req);
}
