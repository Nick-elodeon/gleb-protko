import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { seesMoney } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { canOnEntity, loadEntity } from "@/lib/entities";
import { userActor } from "@/lib/mutate";
import { CARD_LINKS, issueCardLink } from "@/lib/orders-public/links";

const Body = z.object({ purpose: z.enum(["quote", "order", "measure"]), refId: z.string() });

/** «Ссылка клиенту»: выпускает новую ссылку (прежняя живая ссылка того же назначения отзывается). URL показывается один раз. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = await parseBody(req, Body);
  const refId = uuidParam(b.refId, "Объект");
  const refType = CARD_LINKS[b.purpose].refType;
  if (b.purpose === "quote" && !seesMoney(s)) throw new HttpError(403, "КП вам недоступно.");
  const row = await loadEntity(refType, refId);
  if (!row || !canOnEntity(s, "entity.write", refType, row)) throw new HttpError(404, "Объект не найден или нет доступа.");
  const l = await issueCardLink(b.purpose, refId, userActor(s.userId));
  return json({ url: l.url, id: l.id, expiresAt: l.expiresAt?.toISOString() ?? null }, 201);
});
