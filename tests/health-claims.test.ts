/** One brand-claim rule for every text path (content/health-claims.ts) and its use in plan, carousels and montage plaques. */
import { describe, expect, it } from "vitest";
import { claimHit, claimHitIn, emotionAllowed, forbiddenStemHit, POLAR_ETHICS } from "@/lib/content/health-claims";
import { textIssues } from "@/lib/content/d/pure";
import { scrubClaimPlaques, type ClaudeMontagePlan } from "@/lib/montage/claude/plan";
import { occasionHints } from "@/lib/content/d/pure";

describe("Polar health and pressure", () => {
  it("blocks body / health effects in RU, LV, EN", () => {
    for (const t of ["Укрепляет иммунитет", "снимает стресс за 3 минуты", "ускоряет восстановление после тренировки", "выброс дофамина", "mazina stresu", "stiprina imunitāti", "detox your body", "закаливание для всех"]) expect(claimHit("polar", t), t).not.toBeNull();
  });
  it("lets the brand words through: recovery club, ritual, quiet, +4 °C, «от всего сердца»", () => {
    for (const t of ["Polar Recovery Club: ритуал по шагам", "После сеанса тихо и тепло", "+4 °C и пар: по ощущениям — как перезагрузка тишиной", "Спасибо от всего сердца", "Восстановление — это ритм недели"]) expect(claimHit("polar", t), t).toBeNull();
  });
  it("pressure: challenge, countdown, shaming", () => {
    expect(claimHit("polar", "Слабо?")).not.toBeNull();
    expect(claimHit("polar", "Осталось 3 места!")).not.toBeNull();
  });
  it("never applies across brands", () => {
    expect(claimHit("homestory", "укрепляет иммунитет")).toBeNull();
    expect(claimHit("homestory", "выведем любое пятно")).not.toBeNull();
    expect(claimHit("polar", "выведем любое пятно")).toBeNull();
  });
  it("brand stems: «a; b» and long sentences split", () => {
    expect(forbiddenStemHit("лечит; детокс", "Это настоящий детокс")).toBe("детокс");
    expect(forbiddenStemHit("Не обещать «вечную» чистоту и выведение любых пятен. Скидки не суммируются", "скидки не суммируются с картой")).toBe("скидки не суммируются");
    expect(forbiddenStemHit("", "что угодно")).toBeNull();
  });
  it("plan text checks use the same rule; emotions; the prompt block exists", () => {
    expect(textIssues("Холод снимает стресс", { business: "polar" }).join(" ")).toContain("Polar");
    expect(textIssues("Холод снимает стресс", { business: "homestory" })).toEqual([]);
    expect(emotionAllowed("polar", "anxiety")).toBe(false);
    expect(emotionAllowed("homestory", "anxiety")).toBe(true);
    expect(POLAR_ETHICS).toContain("ЭТИКА POLAR");
    expect(claimHitIn("polar", [null, "ок", "иммунитет"])).toBe("иммунитет");
  });
});

describe("montage plaques", () => {
  const anim = (name: string, text: string) => ({ name, title: name, startSec: 0, endSec: 1, fullscreen: false, left: 0, top: 0, width: 100, height: 100, props: { lines: [text] }, code: "" });
  it("a plaque with a Polar health claim is removed and the summary says why", () => {
    const plan: ClaudeMontagePlan = { summary: "Монтаж", cuts: [], captions: { top: 0.7, uppercase: false, accentWords: [], fontSize: 60, hiddenRanges: [] }, animations: [anim("a", "+4 °C"), anim("b", "Сжигает калории")] };
    const out = scrubClaimPlaques(plan, "polar");
    expect(out.animations.map((a) => a.name)).toEqual(["a"]);
    expect(out.summary).toContain("Убраны плашки");
    expect(scrubClaimPlaques(plan, "homestory")).toBe(plan);
  });
});

describe("December lead time", () => {
  it("Christmas reaches the plan of the week 18 days before; a plain date only its own week", () => {
    const occ = [{ id: "christmas", date: new Date("2026-12-24T00:00:00Z"), name: { ru: "Рождество" }, preset: "x", starter: { ru: "" } }, { id: "other", date: new Date("2026-12-24T00:00:00Z"), name: { ru: "Другое" }, preset: "x", starter: { ru: "" } }];
    expect(occasionHints(occ, "2026-12-07", 7).map((o) => o.id)).toEqual(["christmas"]);
    expect(occasionHints(occ, "2026-12-21", 7).map((o) => o.id)).toEqual(["christmas", "other"]);
    expect(occasionHints(occ, "2026-11-23", 7)).toEqual([]);
  });
});

describe("prompts stay sendable: no special-category word (the gateway would refuse the call)", () => {
  it("the ethics blocks and the prompts that carry them", async () => {
    const { textHasSpecialCategory } = await import("@/lib/ai/classes");
    const { HOMESTORY_ETHICS } = await import("@/lib/content/health-claims");
    const { IDEA_GENERATOR_PROMPT } = await import("@/lib/content/d/agents");
    const { THREADS_WEEK_PROMPT } = await import("@/lib/content/d/threads-week");
    const { ownerRules } = await import("@/lib/montage/claude/plan");
    const { IE_ANALYST_PROMPT } = await import("@/lib/content/d/idea-engine-agents");
    for (const [name, text] of Object.entries({ POLAR_ETHICS, HOMESTORY_ETHICS, IDEA_GENERATOR_PROMPT, THREADS_WEEK_PROMPT, IE_ANALYST_PROMPT, ownerRules: ownerRules({ width: 1080, height: 1920, fps: 30 }) })) {
      expect(textHasSpecialCategory(text), name).toBe(false);
    }
  });
});

describe("seasons of the businesses reach the model (no special-category word in names and hints)", () => {
  it("every business season", async () => {
    const { textHasSpecialCategory } = await import("@/lib/ai/classes");
    const { BUSINESS_OCCASIONS } = await import("@/lib/content-core/seasonal");
    for (const o of BUSINESS_OCCASIONS) for (const t of [o.name.ru, o.name.lv, o.hint.ru, o.hint.lv]) expect(textHasSpecialCategory(t), `${o.id}: ${t}`).toBe(false);
  });
});
