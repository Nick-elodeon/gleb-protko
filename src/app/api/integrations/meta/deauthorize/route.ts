import { NextResponse } from "next/server";
import { appSecretForCallbacks, parseSignedRequest, revokeByMetaUser } from "@/lib/content/publish/oauth";

/** Meta «Deauthorize» callback (public, signed): the person removed the app → their accounts are revoked, tokens deleted. */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const p = parseSignedRequest(String(form?.get("signed_request") ?? ""), appSecretForCallbacks());
  if (!p) return NextResponse.json({ error: "bad signature" }, { status: 400 });
  const r = await revokeByMetaUser(p.user_id, "Пользователь удалил приложение в Meta");
  return NextResponse.json({ ok: true, revoked: r.revoked });
}
