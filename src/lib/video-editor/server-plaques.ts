/**
 * The brand's plaques / motion graphics made ON THE SERVER inside the build (owner 12.12: a server build was not finished until a browser tab
 * ran the editor's automatic montage — «Не закрывайте вкладку: монтаж и сборка идут на этом компьютере»). The same montage call the editor
 * makes (`planMontage`: brand kit, the brand's style guide and approved animations, the owner's rules, safe zones, plaque language), with
 * stills taken by ffmpeg from the saved draft instead of the browser's canvas; one fix pass on the issues the checks find (as the editor);
 * the plan goes into the document exactly as the editor applies it (`docWithPlan`: anims, `claude`, captions look, zooms; a «не резать»
 * project never gets the plan's cuts) and is saved as the next version. The editor then only shows it: a project with a stored plan never
 * runs the browser montage again (`pendingAutoMontage`). Any failure leaves the project as it was (the caller keeps `autoMontage` for the
 * editor as the fallback).
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { frameSize } from "@/lib/montage/frame";
import { projectFromClaude, type ClaudeMontagePlan, type MontageGenre } from "@/lib/montage/claude/plan";
import { stillCountForGenre } from "@/lib/montage/genre-detect";
import { newPlanVersion, planMontage, reviseMontage, type CaptionBand, type Still } from "./claude-montage";
import { parseDoc, toProject, type MontageDoc } from "./doc";
import { docWithPlan } from "./editor-ui";
import { keepFonts } from "./plaques";
import { planFeatures, recordMontageRun, recordMontageRevision } from "./montage-run";
import { claimAutoMontage } from "./auto-montage-claim";

/** SA stillTimes (the editor's `stillTimes`): 24 even stills (more for the dense genres) plus the edges; at most 40. */
export function planStillTimes(duration: number, count = 24): number[] {
  const even = Array.from({ length: count }, (_, i) => ((i + 0.5) * duration) / count);
  const all = [...new Set([0.2, 0.8, ...even, duration - 2.5, duration - 1.2, duration - 0.3].filter((t) => t >= 0 && t < duration).map((t) => +t.toFixed(2)))].sort((a, b) => a - b);
  return all.length <= 40 ? all : Array.from({ length: 40 }, (_, i) => all[Math.round((i * (all.length - 1)) / 39)]);
}

/** The caption band of the document's default look in output pixels (the editor's `captionBand`, same formula). */
export function captionBandOf(style: MontageDoc["style"], out: { width: number; height: number }): CaptionBand | undefined {
  const st = style as unknown as { looks?: Record<string, { sizePct: number; lineHeight: number; maxLines: number; y: number }>; defaultLook?: string };
  const look = st.looks?.[st.defaultLook ?? ""];
  if (!look) return undefined;
  const h = out.width * look.sizePct / 100 * look.lineHeight * Math.min(2, look.maxLines);
  return { top: Math.max(0, Math.round(look.y * out.height - h / 2)), height: Math.max(10, Math.round(h)) };
}

/** The words as the montage call takes them (the editor's `cw`): bracketed noise tags dropped. */
export const planWords = (words: MontageDoc["words"]) => words.filter((w) => !/^\[.*\]$/u.test(w.text.trim())).map((w) => ({ w: w.text, s: +w.start.toFixed(2), e: +w.end.toFixed(2) }));

/** A 360 px JPEG still of the draft at `t` (the editor grabs 360 px too). */
function stillAt(file: string, t: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", t.toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=360:-2", "-f", "image2", "-vcodec", "mjpeg", "-q:v", "4", "pipe:1"]);
    const killer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg still timed out")); }, 60_000);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("error", (e) => { clearTimeout(killer); reject(e); });
    p.on("close", (code) => { clearTimeout(killer); const b = Buffer.concat(chunks); if (code === 0 && b.length > 100) resolve(b); else reject(new Error(`ffmpeg still ${code}`)); });
  });
}
export async function draftStills(file: string, times: readonly number[], grab: (file: string, t: number) => Promise<Buffer> = stillAt): Promise<Still[]> {
  const out: Still[] = [];
  for (const t of times) { try { out.push({ t, jpeg: await grab(file, t) }); } catch { /* a missing still is skipped */ } }
  return out;
}

export type ServerPlaquesInput = {
  business: Business; projectId: string; userId: string | null;
  /** the saved draft on this server's disk (stills are taken from it) */
  file: string;
  request: string; genre?: MontageGenre; language: "lv" | "ru" | "en"; keepWhole: boolean;
  /** every source clip's frames may go to the AI (the build's gate) */
  framesAllowed: boolean;
  /** the captions were put into another language than the words (cards ≠ words): the plan must not regroup the cards from the words */
  translated?: boolean;
  /** «без титров» in the task: the captions stay hidden on the whole timeline */
  captions?: boolean;
  /** the `autoMontage.at` stored in the project: removed from every version once the plaques are in (the editor never runs it) */
  autoAt?: string;
  log?: (line: string) => void;
};
export type ServerPlaquesResult = { ok: true; version: number; anims: number; costCents: number } | { ok: false; error: string; costCents: number };
type Deps = { plan: typeof planMontage; revise: typeof reviseMontage; grab?: (file: string, t: number) => Promise<Buffer> };

/** Plaques for the project's current version → the next version. Never throws (the build goes on without them). */
export async function serverPlaques(i: ServerPlaquesInput, deps: Deps = { plan: planMontage, revise: reviseMontage }): Promise<ServerPlaquesResult> {
  const log = i.log ?? (() => undefined);
  let costCents = 0;
  try {
    const [p] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.id, i.projectId));
    if (!p) return { ok: false, error: "project not found", costCents };
    const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, i.projectId), eq(schema.videoVersions.version, p.currentVersion)));
    const parsed = parseDoc(v?.doc);
    if (!parsed.ok) return { ok: false, error: "doc unreadable", costCents };
    const doc = parsed.doc;
    const f = frameSize(doc.frame?.format ?? "reel", 1080, 1920);
    const video = { width: f.w, height: f.h, fps: 30, duration: doc.duration };
    const words = planWords(doc.words);
    const captionBand = captionBandOf(doc.style, video);
    const stills = i.framesAllowed ? await draftStills(i.file, planStillTimes(doc.duration, stillCountForGenre(i.genre, doc.duration)), deps.grab) : [];
    const version = newPlanVersion();
    const base = { business: i.business, projectId: i.projectId, userId: i.userId, video, words, captionBand, framesAllowed: i.framesAllowed, language: i.language, keepWhole: i.keepWhole };
    const t0 = Date.now();
    const r = await deps.plan({ ...base, stills, request: i.request.trim().length >= 3 ? i.request : "Плашки и графика в стиле бренда.", genre: i.genre, version });
    costCents += r.costCents;
    let plan: ClaudeMontagePlan = r.plan;
    log(`plaques: plan ${plan.animations.length} animation(s), ${r.issues.length} issue(s), ${((Date.now() - t0) / 1000).toFixed(1)} s, frames ${r.framesSent}`);
    const planId = randomUUID();
    const speechSec = words.reduce((n, w) => n + Math.max(0, w.e - w.s), 0);
    await recordMontageRun({ planId, business: i.business, projectId: i.projectId, userId: i.userId, genre: plan.genre, genreSource: i.genre ? "confirmed" : "auto", genreConfidence: null,
      planVersion: plan.planVersion ?? version, reference: null, costCents: r.costCents,
      features: planFeatures(plan, { durationSec: doc.duration, wordCount: words.length, stillCount: r.framesSent, speechSec }, r.costCents) }).catch(() => false);
    // the editor's check-and-fix pass: what the checks found goes back once; a fix that fails keeps the plan
    const issues = r.issues.filter((x) => x.problems.length);
    if (issues.length) {
      try {
        const fixed = await deps.revise({ ...base, plan, issues });
        costCents += fixed.costCents; plan = fixed.plan;
        await recordMontageRevision({ planId, business: i.business, costCents: fixed.costCents, manual: false }).catch(() => false);
        log(`plaques: fixed ${fixed.changed.length}, ${fixed.issues.length} issue(s) left`);
      } catch (e) { log(`plaques: fix pass failed — ${(e as Error).message.slice(0, 160)}`); }
    }
    // translated captions stay as they are: the plan may change the look, never regroup the cards from the (other-language) words
    const applied = i.translated && plan.captions.group ? { ...plan, captions: { ...plan.captions, group: undefined } } : plan;
    const { autoMontage: _a, ...rest } = doc as MontageDoc & { autoMontage?: unknown };
    void _a;
    let next = docWithPlan(rest as MontageDoc, applied as ClaudeMontagePlan, { toProject, projectFromClaude, keepFonts });
    if (i.captions === false) next = { ...next, captionOff: [{ start: 0, end: next.duration }] };
    const check = parseDoc(next);
    if (!check.ok) return { ok: false, error: `doc: ${check.error}`, costCents };
    const saved = await db().transaction(async (tx) => {
      const [cur] = await tx.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, i.projectId)).for("update");
      const n = cur.currentVersion + 1;
      await tx.insert(schema.videoVersions).values({ projectId: i.projectId, version: n, doc: check.doc as Record<string, unknown>, source: "ai_plan", note: "Плашки и графика (сервер)", aiRunId: r.aiRunId ?? null, createdBy: i.userId });
      await tx.update(schema.videoProjects).set({ currentVersion: n, updatedAt: new Date() }).where(eq(schema.videoProjects.id, i.projectId));
      return n;
    });
    // the request leaves every stored version: a restored older version never starts the browser montage on top of the server's
    if (i.autoAt) await claimAutoMontage(i.projectId, i.autoAt).catch(() => false);
    return { ok: true, version: saved, anims: check.doc.anims?.length ?? 0, costCents };
  } catch (e) {
    log(`plaques: failed — ${(e as Error).message.slice(0, 200)}`);
    return { ok: false, error: (e as Error).message.slice(0, 300), costCents };
  }
}
