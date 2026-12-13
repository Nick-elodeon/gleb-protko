import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { dSession } from "../../_d";
import { getIdea, ideaView } from "@/lib/content/d/ideas";
import { realiseIdea, realiseState } from "@/lib/content/d/realise";
import { NEW_QUICK_IDEA_ID, openQuickIdea } from "@/lib/content/carousel/quick-idea";

/** GET /api/content/plan/realise?id= — the realisation state of one idea (the realise screen polls it; a reload reads it again). */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.plan");
  const id = z.string().uuid().parse(new URL(req.url).searchParams.get("id"));
  const idea = await getIdea(s, id);
  return json({ state: await realiseState(idea), idea: ideaView(idea) });
});

const Lang = z.enum(["lv", "ru", "en"]);
const Body = z.object({
  /** the idea; left out for a quick carousel that has no idea yet (`quickNew`, redesign 13.12) */
  id: z.string().uuid().optional(),
  /** `/content/carousel/new`: the quiet idea is made (or the person's open one reused) only now, on «Сделать» */
  quickNew: z.object({ business: z.enum(["polar", "homestory"]), brief: z.string().max(4000) }).optional(),
  format: z.enum(["reel", "carousel", "post", "story"]),
  /** the idea's text (prefilled, the person may edit it): the montage request / the carousel request / the post brief */
  request: z.string().max(4000),
  language: Lang.optional(),
  speechLanguage: Lang.optional(),
  /** true: «Язык видео» is the untouched default — the language heard in the clips wins (live 13.12) */
  speechLanguageAuto: z.boolean().optional(),
  assetIds: z.array(z.string().uuid()).max(20).default([]),
  materialIds: z.array(z.string().uuid()).max(20).default([]),
  mainId: z.string().uuid().nullish(),
  /** owner 13.12: the person's taps on the clips (material id → talks / only the picture) */
  roles: z.record(z.string().uuid(), z.enum(["speaking", "broll"])).optional(),
  /** carousel «Понял так» (owner 13.12): slides / photo per slide / language / tone / CTA the person saw; the request goes verbatim */
  plan: z.object({ slides: z.number().int().min(1).max(10).nullable(), photoBySlide: z.array(z.string().uuid().nullable()).max(10), language: z.enum(["lv", "ru", "en"]).nullable(), tone: z.string().max(80).nullable(), cta: z.string().max(160).nullable() }).nullish(),
});

/** POST — «Сделать»: the draft of the idea with the existing builders; never publishes. */
export const POST = route(async (req: Request) => {
  const s = await dSession("content.plan", true);
  const b = await parseBody(req, Body);
  const { id: given, quickNew, ...input } = b;
  const id = given && given !== NEW_QUICK_IDEA_ID ? given : quickNew ? await openQuickIdea(s, quickNew.business, quickNew.brief || input.request) : null;
  if (!id) throw new HttpError(400, "Не найдена идея поста. Откройте экран заново.");
  const state = await realiseIdea(s, id, input);
  return json({ state, idea: ideaView(await getIdea(s, id)) });
});
