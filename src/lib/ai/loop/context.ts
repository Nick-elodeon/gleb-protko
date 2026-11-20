/**
 * Что ИИ-контур добавляет в каждый вызов агента (`run-agent.ts`): скиллы агента в system-промпт и правила Глеба
 * (`lessonsFor`, ≤12) в `facts.owner_rules`. При выключенном `ai.loop` — ничего (поведение как до волны 2).
 */
import type { Business } from "../../db/schema";
import { loadSkills } from "../skills";
import { aiLoopOn } from "./flags";
import { lessonsFor, lessonsWired, RULE_REF, type OwnerRule } from "./lessons";

export type LoopContext = { system: string; skillVersions: Record<string, string>; ownerRules: OwnerRule[] };

const OWNER_RULES_TEXT =
  "Правила владельца (facts.owner_rules) важнее методики и общих советов: соблюдай их. Если правило повлияло на ответ, " +
  "поставь в тексте объяснения ссылку вида {r:a} (буква из поля ref). Других ссылок {r:…} не придумывай.";

export async function loopContext(agentKey: string, business: Business | null): Promise<LoopContext> {
  if (!(await aiLoopOn())) return { system: "", skillVersions: {}, ownerRules: [] };
  let skills = { text: "", versions: {} as Record<string, string> };
  try { skills = loadSkills(agentKey, business); } catch (e) { console.error("[ai-loop] skills", (e as Error).message); }
  const ownerRules = lessonsWired(agentKey) ? await lessonsFor(agentKey, business, null).catch(() => [] as OwnerRule[]) : [];
  const system = [skills.text, ownerRules.length ? OWNER_RULES_TEXT : ""].filter(Boolean).join("\n\n");
  return { system, skillVersions: skills.versions, ownerRules };
}

/** Убрать {r:x} из всех строк ответа; вернуть неизвестные ссылки и использованные. */
export function stripRuleRefs(value: unknown, known: Set<string>): { value: unknown; unknown: string[]; used: string[] } {
  const unknown = new Set<string>(), used = new Set<string>();
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (!v.includes("{r:")) return v;
      for (const m of v.matchAll(RULE_REF)) (known.has(m[1]) ? used : unknown).add(m[1]);
      for (const m of v.matchAll(/\{r:([^}]*)\}/g)) if (!/^[a-l]$/.test(m[1])) unknown.add(m[1]);
      return v.replace(/\s*\{r:[^}]*\}/g, "").replace(/[ \t]{2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), unknown: [...unknown], used: [...used] };
}
