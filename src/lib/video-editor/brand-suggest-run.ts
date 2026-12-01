/**
 * Server side of «Дополнить бренд по ролику»: one short call through the AI gateway (fast tier, low effort) with the speech
 * text as untrusted data. Only the empty fields of the project's own brand are asked for; a complete brand costs nothing.
 */
import { AiUnavailable, askJson } from "@/lib/ai";
import { escapeUntrusted } from "@/lib/ai/untrusted";
import type { Business } from "@/lib/db/schema";
import { getKit, saveKit } from "@/lib/content/carousel/brand";
import type { Actor } from "@/lib/mutate";
import { CLAUDE_MONTAGE_AGENT } from "./claude-montage";
import {
  BRAND_SUGGEST_SCHEMA, MAX_WORDS_CHARS, anyMissing, brandSuggestPrompt, missingFields, picksToPatch, sanitizeSuggestions,
  type BrandSuggestions, type KitState, type SuggestionPicks,
} from "./brand-suggest";

export type SuggestOutcome = { suggestions: BrandSuggestions; missing: ReturnType<typeof missingFields>; costCents: number };

const stateOf = (k: Awaited<ReturnType<typeof getKit>>): KitState => ({ about: k.about, tone: k.tone, rules: k.rules, nicheKeywords: k.nicheKeywords });

export async function suggestBrandFields(c: { business: Business; projectId: string; userId: string | null; words: string; brief?: string }): Promise<SuggestOutcome> {
  const kit = await getKit(c.business);
  const missing = missingFields(stateOf(kit));
  const words = c.words.replace(/\s+/gu, " ").trim().slice(0, MAX_WORDS_CHARS);
  if (!anyMissing(missing) || words.length < 20) return { suggestions: {}, missing, costCents: 0 };
  const p = brandSuggestPrompt({ language: kit.locale, brandName: kit.name, missing, brief: c.brief });
  const user = `Бренд: ${p.brandName}\nНужные поля:\n- ${p.wanted}\n\nПожелание к ролику:\n<untrusted id="1" source="video:request">\n${escapeUntrusted((c.brief ?? "").trim().slice(0, 1000) || "—")}\n</untrusted>\n\nТекст речи:\n<untrusted id="2" source="video:transcript">\n${escapeUntrusted(words)}\n</untrusted>`;
  try {
    const r = await askJson({
      agentKey: CLAUDE_MONTAGE_AGENT, tier: "fast", feature: "montage", system: p.system, messages: [{ role: "user", content: user }], maxTokens: 1500, timeoutMs: 60_000,
      untrusted: true, entity: { type: "video_project", id: c.projectId }, business: c.business, createdBy: c.userId, dataClasses: ["C1"],
      effort: "low", schema: BRAND_SUGGEST_SCHEMA as unknown as Record<string, unknown>,
      logInput: { mode: "brand_suggest", words: words.length, missing },
    });
    let raw: unknown; try { raw = JSON.parse(r.text); } catch { raw = {}; }
    return { suggestions: sanitizeSuggestions(raw, missing), missing, costCents: r.costCents };
  } catch (e) {
    if (e instanceof AiUnavailable) return { suggestions: {}, missing, costCents: 0 };
    throw e;
  }
}

/** Writes the ticked suggestions into the brand card of this business (the other brand is never touched). */
export async function applyBrandPicks(business: Business, picks: SuggestionPicks, actor: Actor) {
  const kit = await getKit(business);
  const patch = picksToPatch(stateOf(kit), picks);
  if (!Object.keys(patch).length) return { applied: [] as string[] };
  await saveKit(business, patch, actor);
  return { applied: Object.keys(patch) };
}
