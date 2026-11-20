import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { setSetting } from "@/lib/settings";

const Body = z.object({ business: z.enum(["polar", "homestory"]) });

/** Владелец говорит, чей это старый единый Instagram-ключ: только этому бизнесу посты уходят по нему сами, остальным пакетом. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  assertCan(s, "content.connect", { business: b.business }, "Подключения соцсетей меняет владелец.");
  await setSetting("content.ig_legacy_business", b.business);
  return json({ ok: true, message: b.business === "polar" ? "Запомнили: это аккаунт Polar." : "Запомнили: это аккаунт HomeStory." });
});
