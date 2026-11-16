import { NextResponse } from "next/server";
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

/** Status page for the confirmation code (Meta shows this link to the person). */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("code") ?? "";
  return new NextResponse(/^[0-9a-f]{16}$/.test(code) ? "Запрос на удаление данных выполнен: токены доступа удалены." : "Код не найден.", { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
