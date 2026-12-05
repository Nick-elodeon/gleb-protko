/**
 * Скиллы-файлы (03-spec §7.3): `src/lib/ai/skills/<key>/{SKILL.md, thresholds.ts, examples.jsonl}`.
 *
 *   SKILL.md       методика и тон (читает модель). Числа только ссылками {t:path} — подставляются из thresholds.ts.
 *                  Строки «@polar …» / «@homestory …» попадают в промпт только своему бизнесу.
 *   thresholds.ts  числа (один источник для кода, промпта и backtest).
 *   examples.jsonl эталоны «факты → правильное предложение» (регресс-тест; в промпт не идут, чтобы не тратить токены).
 *
 * `loadSkills(agentKey, business)` → текст для system-промпта и версии (хеш файла + порогов) для `ai_proposals.skill_versions`
 * и `ai_runs.skill_versions`. Суммарно ≤ 1500 токенов на агента (тест `ai-skills`).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Business } from "../../db/schema";
import { thresholds as ownerBrief } from "./owner-brief/thresholds";
import { thresholds as carouselAssembly } from "./carousel-assembly/thresholds";
import { thresholds as captionHashtags } from "./caption-hashtags/thresholds";
import { thresholds as contentRhythm } from "./content-rhythm-local/thresholds";
import { thresholds as metaAds } from "./meta-ads-reading/thresholds";
import { thresholds as replyTone } from "./client-reply-tone/thresholds";
import { thresholds as leadToPayment } from "./lead-to-payment/thresholds";
import { thresholds as financeMonth } from "./finance-month/thresholds";

export const SKILL_THRESHOLDS = {
  "owner-brief": ownerBrief,
  "carousel-assembly": carouselAssembly,
  "caption-hashtags": captionHashtags,
  "content-rhythm-local": contentRhythm,
  "meta-ads-reading": metaAds,
  "client-reply-tone": replyTone,
  "lead-to-payment": leadToPayment,
  "finance-month": financeMonth,
} as const;
export type SkillKey = keyof typeof SKILL_THRESHOLDS;
export const SKILL_KEYS = Object.keys(SKILL_THRESHOLDS) as SkillKey[];

/** Какие скиллы у агента (волна 2). */
export const AGENT_SKILLS: Record<string, SkillKey[]> = {
  daily_brief: ["owner-brief"],
  carousel_composer: ["carousel-assembly", "caption-hashtags"],
  carousel_revision: ["caption-hashtags"],
  content_plan_writer: ["content-rhythm-local"],
  content_idea_generator: ["content-rhythm-local"],
  content_idea_generator_ie: ["content-rhythm-local"],
  marketing_insights: ["meta-ads-reading"],
  inbound_triage: ["client-reply-tone"],
  quote_drafter: ["lead-to-payment"],
  expense_categorizer: ["finance-month"],
  finance_month_report: ["finance-month"],
};

/** Предел на агента (03-spec §7.3). */
export const MAX_SKILL_TOKENS = 1500;

/** Оценка токенов с запасом: кириллица ≈ 2,5 знака на токен у моделей Anthropic (латиница короче). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2.5);
}

const dirOf = (key: SkillKey) => join(process.cwd(), "src", "lib", "ai", "skills", key);

type Parsed = { meta: Record<string, string>; body: string; raw: string };
const cache = new Map<SkillKey, Parsed>();

export function readSkill(key: SkillKey): Parsed {
  const hit = cache.get(key);
  if (hit) return hit;
  const raw = readFileSync(join(dirOf(key), "SKILL.md"), "utf8");
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  const meta: Record<string, string> = {};
  if (m) for (const line of m[1].split("\n")) { const i = line.indexOf(":"); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  const parsed = { meta, body: (m ? raw.slice(m[0].length) : raw).trim(), raw };
  cache.set(key, parsed);
  return parsed;
}

export function readExamples(key: SkillKey): unknown[] {
  const raw = readFileSync(join(dirOf(key), "examples.jsonl"), "utf8");
  return raw.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as unknown);
}

function lookup(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const k of path.split(".")) { if (!cur || typeof cur !== "object") return undefined; cur = (cur as Record<string, unknown>)[k]; }
  return cur;
}

const fmtNum = (v: number) => (Number.isInteger(v) ? String(v) : String(v).replace(".", ","));

/** Подставить {t:path}; неизвестный путь — ошибка (тест ловит до выкладки). */
export function renderSkill(key: SkillKey, business: Business | null): string {
  const { body } = readSkill(key);
  const th = SKILL_THRESHOLDS[key];
  const lines: string[] = [];
  for (const line of body.split("\n")) {
    const tag = /^@(polar|homestory)\s+/.exec(line);
    if (tag) {
      if (business && business !== tag[1]) continue;
      lines.push(business ? line.slice(tag[0].length) : `${tag[1] === "polar" ? "Polar" : "HomeStory"}: ${line.slice(tag[0].length)}`);
    } else lines.push(line);
  }
  return lines.join("\n").replace(/\{t:([A-Za-z0-9_.]+)\}/g, (_m, p: string) => {
    const v = lookup(th, p);
    if (typeof v !== "number" && typeof v !== "string") throw new Error(`Скилл ${key}: нет порога {t:${p}}`);
    return typeof v === "number" ? fmtNum(v) : v;
  }).replace(/\n{3,}/g, "\n\n").trim();
}

/** Версия скилла: короткий хеш текста и порогов. Меняется при любой правке файла или числа. */
export function skillVersion(key: SkillKey): string {
  const { raw, meta } = readSkill(key);
  const h = createHash("sha256").update(raw).update(JSON.stringify(SKILL_THRESHOLDS[key])).digest("hex").slice(0, 8);
  return `${meta.version ?? "0"}+${h}`;
}

export type LoadedSkills = { text: string; versions: Record<string, string>; tokens: number; keys: SkillKey[] };

/** Скиллы агента для бизнеса: текст в system-промпт и версии. Нет скиллов — пустой текст. */
export function loadSkills(agentKey: string, business: Business | null): LoadedSkills {
  const keys = AGENT_SKILLS[agentKey] ?? [];
  if (!keys.length) return { text: "", versions: {}, tokens: 0, keys: [] };
  const parts = keys.map((k) => renderSkill(k, business));
  const text = `Методика (скиллы; правила владельца owner_rules важнее):\n\n${parts.join("\n\n")}`;
  return { text, versions: Object.fromEntries(keys.map((k) => [k, skillVersion(k)])), tokens: estimateTokens(text), keys };
}
