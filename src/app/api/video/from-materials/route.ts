import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { FROM_MATERIALS, fromMaterialsState, openFromMaterialsJob, preflightMainOriginal, startFromMaterials, storedSpeechMaterialIds } from "@/lib/video-editor/from-materials";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  materialIds: z.array(z.string().uuid()).min(1).max(FROM_MATERIALS.maxClips),
  language: z.enum(["lv", "ru", "en"]),
  speechLanguage: z.enum(["lv", "ru", "en"]).optional(),
  /** true: «Язык видео» is the untouched brand default — the language heard in the clips wins (live 13.12) */
  speechLanguageAuto: z.boolean().optional(),
  /** the task for the AI director; «Только титры» has none */
  request: z.string().trim().max(2000).default(""),
  /** the person confirmed the frames and the speech of these videos may be shown to the AI */
  aiConsent: z.boolean().default(false),
  /** Polar: the client agreed that the speech may be transcribed by the AI (one tick; kept in the task and the montage) */
  speechConsent: z.boolean().default(false),
  /** «Новый ролик»: the main video (with speech) among materialIds; the others are b-roll only */
  mainId: z.string().uuid().optional(),
  /** «Видео уже смонтировано — не резать»: the main video whole, only captions, graphics, music (and b-roll from the other videos) */
  keepWhole: z.boolean().default(false),
  /** «Только титры» of a video too big for the browser: the main video whole, only its captions (no director, no b-roll, no cuts) */
  captionsOnly: z.boolean().default(false),
  /** the brand's plaques made on the server inside the build (owner 12.12); absent = on; false = «без плашек» */
  plaques: z.boolean().optional(),
  /** false = «без титров»: the captions stay hidden */
  captions: z.boolean().optional(),
  /** owner 13.12: the person's taps on the clips (material id → talks / only the picture); every other clip is decided by listening */
  roles: z.record(z.string().uuid(), z.enum(["speaking", "broll"])).optional(),
  deviceWords: z.record(z.string().uuid(), z.array(z.object({ text: z.string().max(80), start: z.number().min(0).max(3600), end: z.number().min(0).max(3600) })).max(3000)).optional(),
});

/** «Ролик из материалов»: Claude picks the pieces of several long pool videos; the draft (≤ 60 s) opens in the editor. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  if (b.mainId && !b.materialIds.includes(b.mainId)) throw new HttpError(400, "Основное видео должно быть среди выбранных.");
  if (!b.captionsOnly && b.request.length < 3) throw new HttpError(400, "Напишите, что смонтировать (хотя бы несколько слов).");
  assertCan(s, "content.write", { business: b.business }, "Недостаточно прав для монтажа видео.");
  // a lost main video (nothing left to fetch it from) is said at once, in words — never a job that dies on a raw ffprobe error
  await preflightMainOriginal(s, b);
  return json({ jobId: startFromMaterials(s, b) });
});

/** Job status: running (stage), done (project link) or error (text for the person). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const url = new URL(req.url);
  // ?ready=1: asked before the browser spends minutes recognising speech — can Claude answer right now?
  if (url.searchParams.get("ready")) {
    const { aiReadyFor } = await import("@/lib/ai");
    const { CLAUDE_MONTAGE_AGENT } = await import("@/lib/video-editor/claude-montage");
    const reason = await aiReadyFor(CLAUDE_MONTAGE_AGENT, "main");
    return json({ ok: !reason, reason });
  }
  // ?stored=id,id&lang=lv&business=…: which of these videos already have recognised speech on the server (background queue / an earlier montage)
  // — the browser skips recognising them (the server reuses the stored words); only existence is answered, never text
  if (url.searchParams.get("stored")) {
    const business = z.enum(["polar", "homestory"]).parse(url.searchParams.get("business"));
    assertCan(s, "content.write", { business }, "Недостаточно прав для монтажа видео.");
    const ids = z.array(z.string().uuid()).max(FROM_MATERIALS.maxClips).parse((url.searchParams.get("stored") ?? "").split(",").filter(Boolean));
    const lang = z.enum(["lv", "ru", "en"]).parse(url.searchParams.get("lang"));
    return json({ ids: await storedSpeechMaterialIds(s, business, ids, lang) });
  }
  // ?open=1: the person's build still running (after a reload / on another device) — the start screen follows it
  if (url.searchParams.get("open")) return json({ jobId: openFromMaterialsJob(s.userId) });
  const st = fromMaterialsState(url.searchParams.get("job") ?? "", s.userId);
  if (!st) throw new HttpError(404, "Сборка не найдена (сервер перезапускался?). Запустите ещё раз.");
  return json(st);
});
