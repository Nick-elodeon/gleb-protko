/**
 * `daily_brief` (SPEC §7): AI text on top of the morning fact list. Input — the digest computed by code
 * (`digest("daily")`: lines + facts); output — a headline, ≤3 actions and ≤3 risks, each pointing to a fact (`factId`).
 * Validator: every number in the text must exist in the facts, every factId must be a real line/fact.
 * Without a key — no manual step: the fact list itself is the fallback (`manualStep: false`).
 */
import { z } from "zod";
import { defineAgent } from "../define-agent";
import { runAgent } from "../run-agent";
import { SYSTEM, type Actor } from "../../mutate";
import { ymd } from "../../time";

export const DailyBriefInput = z.object({
  kind: z.enum(["daily", "evening", "weekly"]).default("daily"),
  date: z.string(),
  lines: z.array(z.object({ key: z.string(), text: z.string() })).max(20),
  /** Numbers the lines are built from (money in cents). */
  facts: z.record(z.string(), z.number()),
});
export type DailyBriefInput = z.infer<typeof DailyBriefInput>;

const Item = z.object({
  text: z.string().min(3).max(160).meta({ title: "Текст", description: "Одно короткое предложение" }),
  factId: z.string().meta({ title: "Строка сводки", description: "Ключ строки факт-листа, на которую опирается пункт" }),
});
export const DailyBriefOutput = z.object({
  headline: z.string().min(3).max(140).meta({ title: "Главное за день", description: "Одной фразой" }),
  actions: z.array(Item).max(3).meta({ title: "Действия на сегодня", description: "До 3 пунктов" }),
  risks: z.array(Item).max(3).meta({ title: "Риски", description: "До 3 пунктов" }),
});
export type DailyBrief = z.infer<typeof DailyBriefOutput>;

/** Numbers as they may appear in text: «1 250», «12,50», «3». */
function numbersIn(s: string): string[] {
  return (s.match(/\d[\d\s  ]*(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(/[\s  ]/g, "").replace(",", ".").replace(/\.0+$/, ""));
}

export function allowedNumbers(input: Pick<DailyBriefInput, "lines" | "facts">): Set<string> {
  const ok = new Set<string>();
  for (const l of input.lines) for (const n of numbersIn(l.text)) ok.add(n);
  for (const v of Object.values(input.facts)) {
    ok.add(String(v)); ok.add(String(Math.abs(v)));
    const eur = Math.abs(v) / 100;
    ok.add(String(Math.round(eur))); ok.add(eur.toFixed(2).replace(/\.00$/, "")); ok.add(eur.toFixed(2));
  }
  return ok;
}

export function validateBrief(out: DailyBrief, input: Pick<DailyBriefInput, "lines" | "facts">): string[] {
  const issues: string[] = [];
  const keys = new Set([...input.lines.map((l) => l.key), ...Object.keys(input.facts)]);
  const ok = allowedNumbers(input);
  const texts = [out.headline, ...out.actions.map((a) => a.text), ...out.risks.map((r) => r.text)];
  for (const t of texts) for (const n of numbersIn(t)) if (!ok.has(n)) issues.push(`Число «${n}» не из фактов: «${t}»`);
  for (const it of [...out.actions, ...out.risks]) if (!keys.has(it.factId)) issues.push(`Нет такого факта: ${it.factId}`);
  return issues;
}

export const dailyBriefAgent = defineAgent({
  key: "daily_brief",
  title: "Сводка дня",
  purpose: "Сформулировать для владельца главное за день, до 3 действий и до 3 рисков по факт-листу сводки.",
  model: "fast",
  input: DailyBriefInput,
  output: DailyBriefOutput,
  instructions: "Пиши по-русски, коротко, как в мессенджере, обращение на «вы». Каждый пункт опирается на одну строку факт-листа (factId = её key). " +
    "Не добавляй чисел, которых нет в фактах; лучше без числа. Если день спокойный — так и скажи.",
  context: (_entity, input) => ({
    facts: { kind: input.kind, date: input.date, lines: input.lines, numbers: input.facts },
    classes: ["C1"],
  }),
  validate: (out, ctx) => {
    const f = ctx.facts as { lines: DailyBriefInput["lines"]; numbers: DailyBriefInput["facts"] };
    return validateBrief(out, { lines: f.lines, facts: f.numbers });
  },
  budgetHint: { maxOutputTokens: 600, timeoutMs: 30_000 },
  manualStep: false,
  approval: null,
});

/**
 * AI text for a digest, or null (no key, pause, budget, invalid answer) — then the fact list is shown alone.
 * For the digest owner (2C) / Telegram pult (2D): `const brief = await dailyBrief(d)`.
 */
export async function dailyBrief(
  d: { kind: "daily" | "evening" | "weekly"; at: Date; lines: { key: string; text: string }[]; facts: Record<string, number> },
  actor: Actor = SYSTEM,
  opts: { depth?: number; runId?: string | null } = {},
): Promise<DailyBrief | null> {
  const date = ymd(d.at);
  const r = await runAgent<DailyBriefInput, DailyBrief>("daily_brief", null, { kind: d.kind, date, lines: d.lines.map(({ key, text }) => ({ key, text })), facts: d.facts }, actor, {
    idempotencyKey: `daily_brief:${d.kind}:${date}:${hashLines(d.lines)}`, depth: opts.depth, runId: opts.runId,
  });
  return r.mode === "ai" && r.output ? r.output : null;
}

function hashLines(lines: { text: string }[]): string {
  let h = 0;
  for (const c of lines.map((l) => l.text).join("|")) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}

/** Plain text of a brief for Telegram: headline, then «→ action», «⚠ risk». */
export function briefText(b: DailyBrief): string {
  return [b.headline, ...b.actions.map((a) => `→ ${a.text}`), ...b.risks.map((r) => `⚠ ${r.text}`)].join("\n");
}
