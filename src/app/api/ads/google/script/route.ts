import { route } from "@/lib/http";
import { HttpError, requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { env } from "@/lib/env";
import { filledScript } from "@/lib/ads/google-script/template";

export const dynamic = "force-dynamic";

/** Готовый скрипт Google Ads с адресом и ключом — для кнопки «Скопировать скрипт». Только владелец; ключ не кэшируется и не логируется. */
export const GET = route(async () => {
  const s = await requireSession("staff");
  assertCan(s, "integration.manage", {}, "Скрипт может скопировать только владелец.");
  const key = env().GOOGLE_SCRIPT_INGEST_KEY?.trim();
  if (!key) throw new HttpError(409, "Приём от скрипта выключен: на сервере не задан ключ.");
  return new Response(filledScript(env().APP_URL, key), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
});
