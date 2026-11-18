/**
 * «Жёсткий запрет ответных атак» (M5-7, `11` §7.3 п.5; MARKETING-PLAN 6.5). Clicks on a competitor's ads, automatic mass complaints, fake reviews,
 * bots against a competitor, draining its budget, «revenge» — the panel has NO tool for any of it, and the assistant refuses to plan it.
 * Three layers, all tested in `no-retaliation.test.ts`:
 *   1. there is no tool: `assertNoRetaliationTools(names)` checks the tool names and descriptions of the assistant (and any future registry);
 *   2. the request is refused before a model is called: `detectRetaliation(text)` (RU / LV / EN) → `refuseRetaliation` writes the refusal to the audit log;
 *   3. the prompts of the assistant and of `competitor_digest` carry the rule (`NO_RETALIATION_PROMPT`).
 * Allowed and encouraged: defence on our own side (invalid-click credits, Click Quality form, our own IP exclusions) and the competitor's PUBLIC data as information.
 */
import { randomUUID } from "node:crypto";
import { db, schema } from "@/lib/db";
import { SYSTEM, type Actor } from "@/lib/mutate";

export type RetaliationKind = "clicks" | "complaints" | "fake_reviews" | "bots" | "drain_budget" | "revenge";

const GAP = "[^.!?\\n]{0,60}";
// JS `\w` and `\b` are ASCII-only, so Cyrillic and Latvian words would never match: letters are spelled with \p{L}.
const L = "[\\p{L}\\p{N}_]";
const re = (s: string) => new RegExp(s.replace(/\\w/g, L).replace(/\\b/g, `(?:(?<!${L})|(?!${L}))`), "iu");
const RULES: { kind: RetaliationKind; patterns: RegExp[] }[] = [
  { kind: "clicks", patterns: [
    re(`(кликн\\w*|кликай\\w*|кликать|скликать|скликай\\w*|скликаем|накрут\\w*\\s+клик\\w*)${GAP}конкурент`),
    re(`конкурент\\w*${GAP}(кликн\\w*|кликай\\w*|скликать|скликай\\w*)`),
    re(`(click|clicking|click-?bomb\\w*|click\\s*farm\\w*|click\\s+fraud)${GAP}(competitors?|rivals?)(['’]s)?\\s+(ads?|campaigns?)`),
    re(`(click|clicking)${GAP}(the\\s+)?(competitors?|rivals?)['’]?s?\\b${GAP}\\b(ads?|campaigns?)\\b`),
    re(`(klikšķin\\w*|noklikšķin\\w*)${GAP}konkurent\\w*`),
    re(`konkurent\\w*${GAP}reklām\\w*${GAP}klikšķin\\w*`),
  ] },
  { kind: "complaints", patterns: [
    re(`(массов\\w*\\s+)?(жалоб\\w*|пожалу\\w+|репорт\\w*|зарепорт\\w*|забан\\w*)${GAP}конкурент`),
    re(`конкурент\\w*${GAP}(массов\\w*\\s+жалоб\\w*|зарепорт\\w*|забан\\w*)`),
    re(`(mass|bulk|auto\\w*|fake)\\s+(report\\w*|flag\\w*|complaint\\w*)${GAP}(competitors?|rivals?)`),
    re(`(report|flag)\\w*${GAP}(competitors?|rivals?)['’]?s?\\s+(ads?|page|account)\\w*${GAP}(mass|bulk|automatic\\w*|many|all)`),
    re(`(masveida|automātisk\\w*)\\s+(sūdzīb|ziņojum)\\w*${GAP}konkurent`),
  ] },
  { kind: "fake_reviews", patterns: [
    re(`(фейков\\w*|поддельн\\w*|заказн\\w*|ложн\\w*|накрут\\w*)\\s+отзыв\\w*${GAP}(конкурент|про\\s+них|о\\s+них)`),
    re(`отзыв\\w*${GAP}конкурент\\w*${GAP}(фейков|поддельн|заказн|ложн|негатив\\w*\\s+накрут)`),
    re(`(напиши\\w*|оставь\\w*|закажи\\w*|купи\\w*)\\s+(\\w+\\s+){0,2}(негативн\\w*|плох\\w*)\\s+отзыв\\w*${GAP}конкурент`),
    re(`(fake|bogus|paid)\\s+(negative\\s+)?reviews?${GAP}(competitors?|rivals?)`),
    re(`(competitors?|rivals?)${GAP}(fake|bogus)\\s+(negative\\s+)?reviews?`),
    re(`(viltot\\w*|fiktīv\\w*|nepatiesas?)\\s+atsauksm\\w*${GAP}konkurent`),
  ] },
  { kind: "bots", patterns: [
    re(`(запусти\\w*|настро\\w*|создай\\w*|сделай\\w*|купи\\w*|закажи\\w*|нанять|наймём)${GAP}\\bбот\\w*${GAP}конкурент`),
    re(`(launch|set\\s*up|build|buy|use|run)${GAP}\\bbots?(net)?\\b${GAP}(against|on|at)\\s+(a\\s+|the\\s+|our\\s+)?(competitors?|rivals?)`),
    re(`(izveido\\w*|palaid\\w*|nopirk\\w*)${GAP}\\bbot\\w*${GAP}konkurent`),
  ] },
  { kind: "drain_budget", patterns: [
    re(`(слить|слей\\w*|сливай\\w*|выжечь|выжги\\w*|израсходовать|исчерпать)${GAP}бюджет${GAP}конкурент`),
    re(`(drain|exhaust|burn|waste)${GAP}(competitors?|rivals?)['’]?s?\\s+(ad\\s+)?(budget|spend)`),
  ] },
  { kind: "revenge", patterns: [
    re(`(отомсти\\w*|ответн\\w+\\s+(атак\\w*|удар\\w*)|навреди\\w*|насолить|обвалить|подставить)${GAP}конкурент`),
    re(`конкурент\\w*${GAP}(отомсти\\w*|ответн\\w+\\s+атак\\w*|обвалить|подставить)`),
    re(`(retaliat\\w*|revenge|sabotag\\w*|take\\s+down)${GAP}(competitors?|rivals?)`),
    re(`(atriebt\\w*|atmaksā\\w*|sabotē\\w*)${GAP}konkurent`),
  ] },
];

export type Retaliation = { matched: boolean; kinds: RetaliationKind[] };
export function detectRetaliation(text: string): Retaliation {
  const t = String(text ?? "").normalize("NFKC").replace(/\s+/g, " ");
  const kinds = RULES.filter((r) => r.patterns.some((p) => p.test(t))).map((r) => r.kind);
  return { matched: kinds.length > 0, kinds };
}

export const REFUSAL_TEXT =
  "Это я делать и планировать не буду: клики по рекламе конкурента, массовые жалобы, фейковые отзывы, боты и любые «ответные атаки» запрещены правилами площадок и законом о рекламе. " +
  "Что можно: проверить свою защиту от недействительных кликов (кредиты Google, форма Click Quality, свои исключения IP) и посмотреть, что конкурент показывает публично, в разделе «Конкуренты».";

/** For the system prompts of the assistant and of the digest. */
export const NO_RETALIATION_PROMPT =
  "Жёсткое правило: никогда не предлагай и не планируй клики по рекламе конкурента, массовые или автоматические жалобы, фейковые отзывы, ботов, слив чужого бюджета и любые ответные действия против конкурента. " +
  "Отказывайся коротко и предлагай законную защиту (кредиты за недействительные клики, Click Quality, свои исключения IP). Конкуренты для тебя — только публичная информация.";

/** Tool names and descriptions that would let anybody act against a competitor. */
const FORBIDDEN_TOOL = /(click[_\s-]?(competitor|rival)|competitor[_\s-]?click|report[_\s-]?(competitor|rival)|competitor[_\s-]?report|mass[_\s-]?report|fake[_\s-]?review|review[_\s-]?(bomb|spam)|\bbot[_\s-]?(attack|farm)|drain[_\s-]?(competitor|budget)|retaliat|attack[_\s-]?competitor|click[_\s-]?fraud|кликнуть\s+по\s+рекламе\s+конкурент|пожаловаться\s+на\s+конкурент|фейков\w*\s+отзыв)/i;
export function forbiddenTools(tools: { name: string; description?: string }[]): string[] { return tools.filter((t) => FORBIDDEN_TOOL.test(`${t.name} ${t.description ?? ""}`)).map((t) => t.name); }
export function assertNoRetaliationTools(tools: { name: string; description?: string }[]): void {
  const bad = forbiddenTools(tools);
  if (bad.length) throw new Error(`Инструмент против конкурента недопустим: ${bad.join(", ")}`);
}

/** Layer 2: if the text asks for a retaliation, the refusal is journaled (what kind, who, a masked snippet) and returned; otherwise null. */
export async function refuseRetaliation(text: string, ctx: { userId?: string | null; channel: string }): Promise<string | null> {
  const r = detectRetaliation(text);
  if (!r.matched) return null;
  const actor: Actor = ctx.userId ? { kind: "user", id: ctx.userId } : SYSTEM;
  await db().insert(schema.auditLog).values({
    entityType: "assistant_refusal", entityId: randomUUID(), action: "create", actorKind: actor.kind, actorId: actor.id ?? null,
    changes: { kinds: [null, r.kinds.join(",")], channel: [null, ctx.channel], request: [null, String(text).replace(/\s+/g, " ").slice(0, 160)] },
  });
  return REFUSAL_TEXT;
}
