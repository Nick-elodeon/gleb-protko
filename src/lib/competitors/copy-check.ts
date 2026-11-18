/**
 * Anti-copying (M5-7, `11` §7.3 п.6; Reklāmas likums ст. 4: copying texts, slogans and visuals of another advertiser is forbidden).
 * Before a text goes to approval it is compared with the corpus of competitor texts we have OBSERVED for the same business: ad texts from the
 * Meta library / manual observations (12 months) and the headlines and descriptions of ads in our SERP snapshots (90 days).
 * The comparison is on word 3-grams (words below 4 are compared as sets): ≥ 0.5 → `warn`, ≥ 0.8 → `block` (the text must change; a block cannot be confirmed).
 * Pure part: `similarity`, `compareWithCorpus`. Database part: `loadCorpus`, `copyFindings`.
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Finding } from "@/lib/marketing/creative/lint";
import { dayShift } from "@/lib/marketing/period";

export const COPY_WARN = 0.5, COPY_BLOCK = 0.8;
export const MIN_WORDS = 4;

export const words = (t: string): string[] => t.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}\s]+/gu, " ").split(/\s+/).filter(Boolean);
export function shingles(w: string[], n = 3): Set<string> {
  if (w.length < n) return new Set(w.length ? [w.join(" ")] : []);
  const s = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) s.add(w.slice(i, i + n).join(" "));
  return s;
}

/** 0..1: the larger of the Jaccard of the 3-grams and the share of the SHORTER text found in the longer one (a slogan inside our paragraph counts). */
export function similarity(a: string, b: string): number {
  const wa = words(a), wb = words(b);
  if (wa.length < MIN_WORDS || wb.length < MIN_WORDS) return 0;
  const A = shingles(wa), B = shingles(wb);
  let inter = 0;
  for (const s of A) if (B.has(s)) inter++;
  const jacc = inter / (A.size + B.size - inter);
  const contain = inter / Math.min(A.size, B.size);
  return Math.round(Math.max(jacc, contain) * 100) / 100;
}

export type CorpusEntry = { text: string; source: string; competitor: string | null };
export type CopyHit = { score: number; entry: CorpusEntry };

export function compareWithCorpus(text: string, corpus: CorpusEntry[]): CopyHit | null {
  let best: CopyHit | null = null;
  for (const e of corpus) { const s = similarity(text, e.text); if (s > (best?.score ?? 0)) best = { score: s, entry: e }; }
  return best && best.score >= COPY_WARN ? best : null;
}

export async function loadCorpus(business: Business, now = new Date()): Promise<CorpusEntry[]> {
  const today = now.toISOString().slice(0, 10);
  const A = schema.adLibraryItems, I = schema.serpItems, C = schema.competitors;
  const lib = await db().select({ text: A.textUntrusted, title: A.title, comp: C.name }).from(A).leftJoin(C, eq(C.id, A.competitorId)).where(and(eq(A.business, business), gte(A.lastSeen, dayShift(today, -365))));
  const serp = await db().select({ title: I.title, desc: I.description, comp: C.name }).from(I).leftJoin(C, eq(C.id, I.competitorId))
    .where(and(eq(I.business, business), eq(I.isUs, false), inArray(I.block, ["ad_top", "ad_bottom"]), gte(I.day, dayShift(today, -90)), sql`${I.title} <> ''`));
  const out: CorpusEntry[] = [];
  const seen = new Set<string>();
  const add = (text: string, source: string, competitor: string | null) => { const t = text.trim(); if (!t || seen.has(t)) return; seen.add(t); out.push({ text: t, source, competitor }); };
  for (const r of lib) { if (r.text) add(r.text, "Meta", r.comp ?? null); if (r.title) add(r.title, "Meta", r.comp ?? null); }
  for (const r of serp) { add(`${r.title} ${r.desc}`, "Google", r.comp ?? null); }
  return out;
}

/** A finding in the format of the linter, or none. `LINT_COPY` is never made a blocker by the owner's ack: ≥ 0.8 is a `block`, below is a `warn`. */
export async function copyFindings(business: Business | null, text: string, now = new Date()): Promise<Finding[]> {
  if (!business || words(text).length < MIN_WORDS) return [];
  const hit = compareWithCorpus(text, await loadCorpus(business, now));
  if (!hit) return [];
  const who = hit.entry.competitor ? `«${hit.entry.competitor}»` : "конкурента";
  const snippet = hit.entry.text.slice(0, 80);
  return [{
    code: "LINT_COPY", level: hit.score >= COPY_BLOCK ? "block" : "warn", term: snippet.toLowerCase(), index: 0,
    message: `Текст очень похож на рекламу ${who} (${Math.round(hit.score * 100)} % совпадения, ${hit.entry.source}): «${snippet}…»`,
    hint: "Копировать тексты и слоганы другого рекламодателя нельзя (Reklāmas likums, ст. 4). Перепишите своими словами и своим оффером.",
  }];
}
