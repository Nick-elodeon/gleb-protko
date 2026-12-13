/**
 * «Понял так» on the server: the person's «Что сделать» read by the fast tier with a short timeout, with the picked photos' descriptions
 * (so «первым — фото с купелью» finds the photo). Slow, off or broken → the rough reading (`roughBriefPlan`); never an error to the person.
 */
import type { Business } from "@/lib/db/schema";
import { askJson } from "@/lib/ai/structured";
import { escapeUntrusted } from "@/lib/ai/untrusted";
import { normalizePlan, roughBriefPlan, type BriefPhoto, type BriefPlan } from "./brief-plan";

export const UNDERSTAND_AGENT = "carousel_brief_plan";
export const UNDERSTAND_TIMEOUT_MS = 8_000;

const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["slides", "photoBySlide", "language", "tone", "cta"],
  properties: {
    slides: { type: ["integer", "null"] },
    photoBySlide: { type: "array", items: { type: ["string", "null"] } },
    language: { type: ["string", "null"], enum: ["lv", "ru", "en", null] },
    tone: { type: ["string", "null"] },
    cta: { type: ["string", "null"] },
  },
} as const;

const SYSTEM = [
  "You read a short request for an Instagram carousel and return what it decides, as JSON. Never invent what the request does not say: null.",
  "slides: the number of slides if the request names it, else null.",
  "photoBySlide: index 0 = slide 1; the photo id for a slide when the request says which photo goes there (by its number «фото 2» or by what it shows, using the descriptions); null for slides it does not assign. «последний» = the last slide.",
  "language: lv / ru / en if the request says in which language the text must be, else null. tone: the tone in the request's words, else null. cta: the call to action in the request's words, else null.",
].join("\n");

export async function understandBrief(o: { business: Business; brief: string; photos: BriefPhoto[]; userId: string | null; ai?: boolean }): Promise<{ plan: BriefPlan; by: "ai" | "rough" }> {
  const rough = roughBriefPlan(o.brief, o.photos);
  if (o.ai === false || o.brief.trim().length < 3) return { plan: rough, by: "rough" };
  try {
    const user = `Request:\n${o.brief.slice(0, 2000)}\n\nPhotos (in the person's order):\n${o.photos.map((p, i) => `${i + 1}. id=${p.assetId} — ${(p.description ?? "").slice(0, 200) || "no description"}`).join("\n")}`;
    const r = await Promise.race([
      askJson({
        agentKey: UNDERSTAND_AGENT, tier: "fast", feature: "carousel", system: SYSTEM, messages: [{ role: "user", content: escapeUntrusted(user) }], maxTokens: 600, timeoutMs: UNDERSTAND_TIMEOUT_MS,
        untrusted: true, entity: { type: "carousel_brief", id: o.business }, business: o.business, createdBy: o.userId, dataClasses: ["C0", "C1"], effort: "low",
        schema: SCHEMA as unknown as Record<string, unknown>, logInput: { mode: "carousel_brief_plan", photos: o.photos.length, chars: o.brief.length },
      }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), UNDERSTAND_TIMEOUT_MS + 500)),
    ]);
    const plan = normalizePlan(JSON.parse(r.text), o.photos);
    // the AI saw nothing the rough reading did not: keep whichever says more
    return { plan: { slides: plan.slides ?? rough.slides, photoBySlide: plan.photoBySlide.length ? plan.photoBySlide : rough.photoBySlide, language: plan.language ?? rough.language, tone: plan.tone ?? rough.tone, cta: plan.cta ?? rough.cta }, by: "ai" };
  } catch {
    return { plan: rough, by: "rough" };
  }
}
