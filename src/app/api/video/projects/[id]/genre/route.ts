import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { MONTAGE_GENRES } from "@/lib/montage/claude/plan";
import { detectGenre } from "@/lib/video-editor/montage-genre";

// SA MONTAGE-GENRES MG2 (POST .../montage/genre): «what kind of video is this?». Free; rules first, a cheap model only when they are unsure.
type Ctx = { params: Promise<{ id: string }> };
const genreKey = z.enum(MONTAGE_GENRES);
const count = z.number().min(0).max(100_000);
const signals = z.object({
  durationSec: z.number().min(0).max(100_000), wordCount: count, speechRatio: z.number().min(0).max(1), wpm: z.number().min(0).max(2000), turns: count,
  sceneRate: z.number().min(0).max(10_000).nullable(), aspect: z.enum(["landscape", "portrait", "square"]),
  numberFirst: z.boolean(), listCountPhrase: z.boolean(), price: z.boolean(), domain: z.boolean(), address: z.boolean(), productMentioned: z.boolean(),
  lexicon: z.partialRecord(genreKey, z.number().min(0).max(20)), hasRequest: z.boolean(),
}).strict();
const jpeg = z.string().min(100).max(200_000).regex(/^[A-Za-z0-9+/=]+$/u);
const Body = z.object({
  language: z.enum(["ru", "en", "lv"]).default("ru"), signals,
  words: z.array(z.object({ w: z.string().max(80), s: z.number().min(0), e: z.number().min(0) }).strict()).max(400),
  request: z.string().max(1000).optional(), stills: z.array(jpeg).max(6).default([]), framesAllowed: z.boolean().default(false),
}).strict();

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  const stills = b.framesAllowed ? b.stills.map((x) => Buffer.from(x, "base64")).filter((buf) => buf[0] === 0xff && buf[1] === 0xd8) : [];
  return json(await detectGenre({ business: project.business, projectId: project.id, userId: s.userId, signals: b.signals, words: b.words, request: b.request, language: b.language, stills, framesAllowed: b.framesAllowed }));
});
