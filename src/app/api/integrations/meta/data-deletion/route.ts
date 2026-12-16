import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { appSecretForCallbacks, deletionStatusUrl, parseSignedRequest, revokeByMetaUser } from "@/lib/content/publish/oauth";

/**
 * Meta «Data Deletion Request» callback (public: signed by Meta). The signed request is verified with the app secret; the
 * person's accounts are revoked and their tokens deleted at once. Answers with Meta's `{url, confirmation_code}`.
 */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const signed = String(form?.get("signed_request") ?? "");
  const p = parseSignedRequest(signed, appSecretForCallbacks());
  if (!p) return NextResponse.json({ error: "bad signature" }, { status: 400 });
  const r = await revokeByMetaUser(p.user_id, "Запрос Meta на удаление данных");
  return NextResponse.json({ url: deletionStatusUrl(r.code), confirmation_code: r.code });
}

/** Old status link (requests answered before 16.12): sends the person to the public status page. */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("code") ?? "";
  const u = new URL("/data-deletion", env().APP_URL);
  u.searchParams.set("code", code);
  u.searchParams.set("lang", "en");
  return NextResponse.redirect(u, 308);
}
