import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { ClaudePlanSchema } from "@/lib/video-editor/doc";
import { referenceFor } from "@/lib/video-editor/montage-reference";
import { planFeatures, recordMontageRevision, recordMontageRun } from "@/lib/video-editor/montage-run";
import { MAX_STILLS, newPlanVersion, jobState, planMontage, reviseMontage, startJob } from "@/lib/video-editor/claude-montage";
import { MONTAGE_GENRES, type ClaudeMontagePlan } from "@/lib/montage/claude/plan";
import { detectLanguage } from "@/lib/video-editor/caption-text";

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
  /** the language of the captions on screen (the plaques are written in it); without it the server reads it from the words */
  language: z.enum(["lv", "ru", "en"]).optional(),
  /** the editor's copy says «не резать» (the server also reads it from the stored project) */
  keepWhole: z.boolean().optional(),
};
const Body = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("plan"), ...common, request: z.string().trim().min(3).max(2000), genre: z.enum(MONTAGE_GENRES).optional(), genreSource: z.enum(["confirmed", "changed"]).optional(), genreConfidence: z.number().min(0).max(1).optional(), reference: z.unknown().optional(), stills: z.array(z.object({ t: z.number().min(0).max(3600), jpeg })).max(MAX_STILLS).default([]) }),
  z.object({ mode: z.literal("revise"), ...common, plan: ClaudePlanSchema, feedback: z.string().trim().max(2000).optional(), planId: z.string().uuid().optional(), issues: z.array(issue).max(40).optional(),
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
  const language = b.language ?? detectLanguage(b.words.map((w) => w.w)) ?? undefined;
  // «Видео уже смонтировано — не резать» (owner 10.12): the stored project decides, the request cannot switch it off
  const keepWhole = b.keepWhole === true || (await storedKeepWhole(project.id, project.currentVersion));
  const base = { business: project.business, projectId: project.id, userId: s.userId, video: b.video, words: b.words, captionBand: b.captionBand, framesAllowed: b.framesAllowed, language, keepWhole };
  if (b.mode === "plan") {
    const stills = b.stills.map((f) => ({ t: f.t, jpeg: toJpeg(f.jpeg) }));
    const version = newPlanVersion();
    const ref = referenceFor(b.reference, version);
    // SA MG0: one montage_runs row per plan (numbers and enum words only); a failed write never touches the answer
    const planId = randomUUID();
    return json({ jobId: startJob(project.id, s.userId, "plan", async () => {
      const r = await planMontage({ ...base, stills, request: b.request, genre: b.genre, version, ...ref });
      const speechSec = b.words.reduce((sum, w) => sum + Math.max(0, w.e - w.s), 0);
      await recordMontageRun({ planId, business: project.business, projectId: project.id, userId: s.userId, genre: r.plan.genre, genreSource: ref.reference ? "reference" : b.genreSource ?? (b.genre ? "confirmed" : "auto"), genreConfidence: b.genreConfidence ?? null,
        planVersion: r.plan.planVersion ?? version, reference: (ref.reference as unknown as Record<string, unknown>) ?? null, costCents: r.costCents,
        features: planFeatures(r.plan, { durationSec: b.video.duration, wordCount: b.words.length, stillCount: r.framesSent, speechSec }, r.costCents) });
      return { ...r, planId };
    }) });
  }
  const frames = (b.frames ?? []).map((f) => ({ name: f.name, t: f.t, jpeg: toJpeg(f.jpeg) }));
  return json({ jobId: startJob(project.id, s.userId, "revise", async () => {
    const r = await reviseMontage({ ...base, plan: b.plan as ClaudeMontagePlan, feedback: b.feedback, issues: b.issues, frames });
    if (b.planId) await recordMontageRevision({ planId: b.planId, business: project.business, costCents: r.costCents, manual: Boolean(b.feedback) });
    return { ...r, ...(b.planId ? { planId: b.planId } : {}) };
  }) });
});

/** The project's current version is a «не резать» one. */
async function storedKeepWhole(projectId: string, version: number): Promise<boolean> {
  const { db, schema } = await import("@/lib/db");
  const { and, eq } = await import("drizzle-orm");
  const [v] = await db().select({ doc: schema.videoVersions.doc }).from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, projectId), eq(schema.videoVersions.version, version)));
  return (v?.doc as { keepWhole?: unknown } | undefined)?.keepWhole === true;
}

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
