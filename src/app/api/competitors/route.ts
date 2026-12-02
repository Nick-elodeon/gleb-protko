import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { userActor } from "@/lib/mutate";
import { enqueue, Q } from "@/lib/queue";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { addCompetitor, addDomain, addPage, removeDomain, saveScannerSettings, setWatch, updateCompetitor, watchHot } from "@/lib/competitors/store";
import { markEvent, proposeKeyCard } from "@/lib/competitors/actions";
import { addObservation } from "@/lib/competitors/adlibrary/manual";
import { purgeAdLibrary } from "@/lib/competitors/retention";
import { competitorsSession, needC } from "./_lib";

const Biz = z.enum(["polar", "homestory"]);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), business: Biz, name: z.string().trim().min(2).max(80), domains: z.array(z.string().max(200)).max(10).default([]), kind: z.enum(["business", "person"]).default("business"), notes: z.string().max(1000).optional(), priceNotes: z.string().max(500).optional(), metaPageId: z.string().max(30).optional(), instagram: z.string().max(60).optional() }),
  z.object({ action: z.literal("update"), business: Biz, id: z.string().uuid(), name: z.string().trim().min(2).max(80).optional(), notes: z.string().max(1000).optional(), priceNotes: z.string().max(500).optional(), status: z.enum(["active", "archived"]).optional(), kind: z.enum(["business", "person"]).optional() }),
  z.object({ action: z.literal("add_domain"), business: Biz, id: z.string().uuid(), domain: z.string().max(200) }),
  z.object({ action: z.literal("remove_domain"), business: Biz, id: z.string().uuid(), domain: z.string().max(200) }),
  z.object({ action: z.literal("add_page"), business: Biz, id: z.string().uuid(), platform: z.enum(["meta", "instagram", "google_transparency"]), externalId: z.string().max(30).optional(), handle: z.string().max(60).optional() }),
  z.object({ action: z.literal("settings"), business: Biz, enabled: z.boolean().optional(), location: z.string().max(80).optional(), device: z.enum(["mobile", "desktop"]).optional(), langs: z.array(z.enum(["lv", "ru", "en"])).max(3).optional(), hotExtra: z.boolean().optional(), ourDomains: z.array(z.string().max(200)).max(20).optional() }),
  z.object({ action: z.literal("watch"), business: Biz, keywordId: z.string().uuid(), on: z.boolean() }),
  z.object({ action: z.literal("watch_hot"), business: Biz }),
  z.object({ action: z.literal("event"), business: Biz, id: z.string().uuid(), what: z.enum(["seen", "dismiss"]) }),
  z.object({ action: z.literal("observation"), business: Biz, competitorId: z.string().uuid(), text: z.string().max(2000).optional(), title: z.string().max(300).optional(), url: z.string().max(600).optional(), seenOn: z.string().max(10).optional(), note: z.string().max(500).optional() }),
  z.object({ action: z.literal("propose_key"), business: Biz, keywordId: z.string().uuid() }),
  z.object({ action: z.literal("refresh"), business: Biz }),
  z.object({ action: z.literal("purge_ads"), business: Biz, competitorId: z.string().uuid().optional() }),
  // радар (из Social Assist): страница Facebook по ссылке и чтение библиотеки сейчас (а не только по понедельникам)
  z.object({ action: z.literal("radar_page"), business: Biz, id: z.string().uuid(), link: z.string().trim().min(3).max(300) }),
  z.object({ action: z.literal("radar_refresh"), business: Biz }),
]);

/**
 * Actions of the competitors screen (M5-5). The right is checked per business on the server; the business of the body is the only scope, and every
 * service function filters by it, so an id of another business answers 404. Nothing here reaches an ad cabinet or acts against a competitor.
 */
export const POST = route(async (req: Request) => {
  const s = await competitorsSession();
  const b = await parseBody(req, Body);
  const actor = userActor(s.userId);
  if (b.action === "event" && b.what === "seen") needC(s, "competitors.read", b.business); else needC(s, "competitors.run", b.business, "Менять конкурентов может владелец или менеджер бизнеса.");
  switch (b.action) {
    case "add": return json({ ok: true, competitor: await addCompetitor(b.business, b, actor) }, 201);
    case "update": return json({ ok: true, competitor: await updateCompetitor(b.business, b.id, b, actor) });
    case "add_domain": return json({ ok: true, domain: await addDomain(b.business, b.id, b.domain, actor) });
    case "remove_domain": await removeDomain(b.business, b.id, b.domain, actor); return json({ ok: true });
    case "add_page": await addPage(b.business, b.id, b, actor); return json({ ok: true });
    case "settings": return json({ ok: true, settings: await saveScannerSettings(b.business, b, actor) });
    case "watch": await setWatch(b.business, b.keywordId, b.on, actor); return json({ ok: true });
    case "watch_hot": return json({ ok: true, added: await watchHot(b.business, actor) });
    case "event": await markEvent(b.business, b.id, b.what, actor); return json({ ok: true });
    case "observation": return json({ ok: true, item: await addObservation(b.business, b, actor) }, 201);
    case "propose_key": return json({ ok: true, ...(await proposeKeyCard(b.business, b.keywordId, actor)) });
    case "refresh": {
      const r = await hitRate(`serp-refresh:${s.userId}`, { max: 3, windowMs: 60 * 60_000 });
      if (!r.ok) throw new RateLimited(r.retryAfterSec);
      // the same slot again only fills the keywords that have no snapshot yet; the monthly limit is checked before every call
      await enqueue(Q.serpDaily, { slot: "morning", businesses: [b.business] }, { singletonKey: `serp-manual:${b.business}:${new Date().toISOString().slice(0, 13)}` });
      return json({ ok: true, queued: true });
    }
    case "radar_page": {
      const { parsePageInput } = await import("@/lib/competitors/adlibrary/radar");
      const p = parsePageInput(b.link);
      if (!p) throw new HttpError(422, "Это не ссылка на страницу Facebook и не её номер.");
      if (p.kind === "vanity") throw new HttpError(422, "По такой ссылке номер страницы не виден. Откройте страницу → «Информация» → «Прозрачность страницы» и вставьте номер.");
      await addPage(b.business, b.id, { platform: "meta", externalId: p.pageId }, actor);
      return json({ ok: true, pageId: p.pageId });
    }
    case "radar_refresh": {
      const r = await hitRate(`adlib-refresh:${s.userId}`, { max: 3, windowMs: 60 * 60_000 });
      if (!r.ok) throw new RateLimited(r.retryAfterSec);
      const { syncAdLibrary } = await import("@/lib/competitors/adlibrary/api");
      const run = await syncAdLibrary(b.business);
      return json({ ok: true, fetched: run.fetched, created: run.created, stopped: run.stopped });
    }
    case "purge_ads": assertCan(s, "integration.manage", {}, "Данные Meta Ad Library удаляет владелец."); return json({ ok: true, deleted: await purgeAdLibrary(b.business, { competitorId: b.competitorId, actor }) });
  }
  throw new HttpError(400, "Неизвестное действие.");
});
