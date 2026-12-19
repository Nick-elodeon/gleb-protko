import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { openVideoJob, startVideoJob, videoJobState } from "@/lib/video-editor/video-job";

const Lang = z.enum(["lv", "ru", "en"]);
const Business = z.enum(["polar", "homestory"]);

const Body = z.discriminatedUnion("mode", [
  /** «Только титры»: one pool video → the same video 9:16 with the captions burned in, a new pool material */
  z.object({ mode: z.literal("captions"), business: Business, materialId: z.string().uuid(), speechLanguage: Lang.optional() }),
  /** «Монтаж»: the existing server build (from-materials) behind the same task */
  z.object({
    mode: z.literal("montage"), business: Business,
    materialIds: z.array(z.string().uuid()).min(1).max(10),
    language: Lang, speechLanguage: Lang.optional(), speechLanguageAuto: z.boolean().optional(),
    request: z.string().trim().max(2000).default(""),
    aiConsent: z.boolean().default(false), speechConsent: z.boolean().default(false),
    mainId: z.string().uuid().optional(), keepWhole: z.boolean().default(false), plaques: z.boolean().optional(), captions: z.boolean().optional(),
    roles: z.record(z.string().uuid(), z.enum(["speaking", "broll"])).optional(),
  }),
]);

/** Create a «Видео» task (or get the one already running for the same request). Rights as the other content routes: content.write for the business. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  return json(await startVideoJob(s, b));
});

/** `?job=<id>` — status: queued | working | done | failed, stage, percent, result / error. `?open=1` — the person's task still running. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const url = new URL(req.url);
  if (url.searchParams.get("open")) return json({ jobId: openVideoJob(s.userId) });
  const st = videoJobState(url.searchParams.get("job") ?? "", s.userId);
  if (!st) throw new HttpError(404, "Задача не найдена (сервер перезапускался?). Запустите ещё раз.");
  return json(st);
});
