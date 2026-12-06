import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { ClaudePlanSchema } from "@/lib/video-editor/doc";
import { referenceFor } from "@/lib/video-editor/montage-reference";
import { MAX_STILLS, newPlanVersion, jobState, planMontage, reviseMontage, startJob } from "@/lib/video-editor/claude-montage";
import { MONTAGE_GENRES, type ClaudeMontagePlan } from "@/lib/montage/claude/plan";

type Ctx = { params: Promise<{ id: string }> };
const jpeg = z.string().min(100).max(400_000).regex(/^[A-Za-z0-9+/=]+$/u);
const word = z.object({ w: z.string().max(80), s: z.number().min(0), e: z.number().min(0) });
const video = z.object({ width: z.number().int().min(100).max(4096), height: z.number().int().min(100).max(4096), fps: z.number().min(1).max(120), duration: z.number().positive().max(3600) });
const issue = z.object({ name: z.string().max(80), problems: z.array(z.string().max(300)).max(20) });
const common = {
  // a video without speech is allowed (SA MG2): the model is told there is no speech
  video, words: z.array(word).max(6000),
  captionBand: z.object({ top: z.number().min(0), height: z.number().min(10).max(1200) }).optional(),
  /** the person confirmed the stills may be shown to the AI (only our own people on screen, nothing about health) */
  framesAllowed: z.boolean().default(false),
};
const Body = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("plan"), ...common, request: z.string().trim().min(3).max(2000), genre: z.enum(MONTAGE_GENRES).optional(), reference: z.unknown().optional(), stills: z.array(z.object({ t: z.number().min(0).max(3600), jpeg })).max(MAX_STILLS).default([]) }),
  z.object({ mode: z.literal("revise"), ...common, plan: ClaudePlanSchema, feedback: z.string().trim().max(2000).optional(), issues: z.array(issue).max(40).optional(),
    frames: z.array(z.object({ name: z.string().max(80), t: z.number().min(0).max(3600), jpeg })).max(16).optional() }),
]);
const toJpeg = (b64: string) => {
  const buf = Buffer.from(b64, "base64");
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(400, "Кадры должны быть JPEG.");
  return buf;
};

/** «Смонтировать через Claude»: starts the montage in the background (it takes minutes) and returns the job id. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  const base = { business: project.business, projectId: project.id, userId: s.userId, video: b.video, words: b.words, captionBand: b.captionBand, framesAllowed: b.framesAllowed };
  if (b.mode === "plan") {
    const stills = b.stills.map((f) => ({ t: f.t, jpeg: toJpeg(f.jpeg) }));
    return json({ jobId: startJob(project.id, s.userId, "plan", () => planMontage({ ...base, stills, request: b.request, genre: b.genre, ...referenceFor(b.reference, newPlanVersion()) })) });
  }
  const frames = (b.frames ?? []).map((f) => ({ name: f.name, t: f.t, jpeg: toJpeg(f.jpeg) }));
  return json({ jobId: startJob(project.id, s.userId, "revise", () => reviseMontage({ ...base, plan: b.plan as ClaudeMontagePlan, feedback: b.feedback, issues: b.issues, frames })) });
});

/** Job status: running (with seconds), done (the plan) or error (text for the person). */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  const id = new URL(req.url).searchParams.get("job") ?? "";
  const st = jobState(id, project.id);
  if (!st) throw new HttpError(404, "Задача монтажа не найдена (сервер перезапускался?). Запустите монтаж ещё раз.");
  return json(st);
});
