/** П5: скиллы-файлы (03-spec §7.3): ≤1500 токенов на агента, числа правил G/M/K перенесены без изменений, {t:…} подставляются. */
import { describe, it, expect } from "vitest";
import { AGENT_SKILLS, MAX_SKILL_TOKENS, SKILL_KEYS, loadSkills, readExamples, readSkill, renderSkill, skillVersion, SKILL_THRESHOLDS } from "@/lib/ai/skills";
import { RULES } from "@/lib/ai/skills/meta-ads-reading/thresholds";
import { ruleDefaults } from "@/lib/marketing/rules/catalog";
import { RULE_BY_KEY } from "@/lib/marketing/rules/catalog";

describe("skills", () => {
  it("wave 2 set is complete, every file has frontmatter, examples parse", () => {
    expect([...SKILL_KEYS].sort()).toEqual(["caption-hashtags", "carousel-assembly", "client-reply-tone", "content-rhythm-local", "finance-month", "lead-to-payment", "meta-ads-reading", "owner-brief"]);
    for (const k of SKILL_KEYS) {
      const s = readSkill(k);
      expect(s.meta.id).toBe(k);
      expect(s.meta.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(readExamples(k).length).toBeGreaterThanOrEqual(5);
      expect(skillVersion(k)).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{8}$/);
    }
  });
  it("token limit: ≤1500 per agent for every business", () => {
    for (const agent of Object.keys(AGENT_SKILLS)) for (const biz of ["polar", "homestory", null] as const) {
      const l = loadSkills(agent, biz);
      expect(l.tokens, `${agent}/${biz}`).toBeLessThanOrEqual(MAX_SKILL_TOKENS);
      expect(l.text).not.toMatch(/\{t:/);
    }
  });
  it("numbers of G1–G12, M1–M6, K1–K2 are the rule engine's defaults, unchanged", () => {
    for (const [key, v] of Object.entries(RULES)) {
      expect(RULE_BY_KEY.has(key) || key === "G8", key).toBe(true);
      if (RULE_BY_KEY.has(key)) expect(v, key).toEqual(ruleDefaults(key));
    }
    // every G/M/K rule of the engine has its thresholds here
    for (const k of RULE_BY_KEY.keys()) if (/^(G|M|K)\d+$/.test(k)) expect(Object.keys(RULES), k).toContain(k);
  });
  it("business lines go only to their business; numbers are substituted", () => {
    const p = renderSkill("caption-hashtags", "polar"), h = renderSkill("caption-hashtags", "homestory");
    expect(p).toMatch(/обещаний лечения/);
    expect(h).not.toMatch(/обещаний лечения/);
    expect(renderSkill("meta-ads-reading", null)).toContain(`${SKILL_THRESHOLDS["meta-ads-reading"].noTouchHoursAfterChange} часов`);
  });
});
