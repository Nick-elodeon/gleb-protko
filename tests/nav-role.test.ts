/** П9 (§3.2, §10.3): ключи nav.ai / nav.content / nav.ads и меню каждой роли и должности; деньги не у всех. */
import { describe, it, expect } from "vitest";
import { can, seesTotals, seesMoney, type CanSession } from "@/lib/auth/can";
import { visibleNav } from "@/lib/nav-role";
import { menuV2, barV2, MENU_V2, BOTTOM_BAR_V2 } from "@/components/nav-config";
import { FEATURE_DEFAULTS } from "@/lib/auth/flags";
import type { Session } from "@/lib/auth";

type Flags = Session["flags"];
const NO_FLAGS: Flags = { finance: false, health: false, export: false, approve: false };
function s(role: Session["role"], job: Session["job"], over: Partial<Session> = {}): CanSession {
  return { userId: `u-${role}-${job}`, role, name: "Тест", job, businesses: ["polar", "homestory"], flags: { ...NO_FLAGS, finance: role === "owner" }, approveLimitCents: null, features: { ...FEATURE_DEFAULTS, "ui.owner_v2": true }, ...over } as CanSession;
}
const labels = (xs: { label: string }[]) => xs.map((x) => x.label);
const roleKey = (x: CanSession) => (x.role === "viewer" ? "viewer" : (x.job as "owner"));
const main = (x: CanSession, scope: "all" | "polar" | "homestory" = "all") => labels(menuV2(roleKey(x), visibleNav(x), scope).main);

const OWNER = s("owner", "owner");
// Исполнитель (Николай): та же роль owner; «исполнитель» — настройка, а не отдельная роль прав, поэтому меню и права как у владельца.
const EXECUTOR = s("owner", "owner", { userId: "u-executor", name: "Николай" });
const HS_MANAGER = s("manager", "manager", { businesses: ["homestory"] });
const HS_MANAGER_FIN = s("manager", "manager", { businesses: ["homestory"], flags: { ...NO_FLAGS, finance: true } });
const POLAR_ADMIN = s("manager", "admin", { businesses: ["polar"] });
const SMM = s("staff", "smm");
const MASTER = s("staff", "master", { businesses: ["homestory"] });
const VIEWER = s("viewer", "manager");

describe("ключи nav.ai / nav.content / nav.ads (§3.2)", () => {
  it("«Что сделал ИИ» (nav.ai): только владелец и исполнитель", () => {
    for (const who of [OWNER, EXECUTOR]) expect(can(who, "nav.ai")).toBe(true);
    for (const who of [HS_MANAGER, POLAR_ADMIN, SMM, MASTER, VIEWER]) expect(can(who, "nav.ai")).toBe(false);
  });
  it("Контент и Реклама: владелец, исполнитель и SMM; менеджер, админ, мастер, наблюдатель — нет", () => {
    for (const k of ["nav.content", "nav.ads"] as const) {
      for (const who of [OWNER, EXECUTOR, SMM]) expect(can(who, k), `${who.job} ${k}`).toBe(true);
      for (const who of [HS_MANAGER, HS_MANAGER_FIN, POLAR_ADMIN, MASTER, VIEWER]) expect(can(who, k), `${who.job} ${k}`).toBe(false);
    }
  });
  it("SMM без должности smm (обычный сотрудник) контент и рекламу не получает", () => {
    expect(can(s("staff", "master"), "nav.content")).toBe(false);
    expect(can(s("staff", "master"), "nav.ads")).toBe(false);
  });
  it("ИИ можно скрыть тем же флагом, что и раньше (nav.autopilot)", () => {
    const off = s("owner", "owner", { features: { ...FEATURE_DEFAULTS, "nav.autopilot": false } });
    expect(can(off, "nav.ai")).toBe(false);
    expect(can(off, "nav.autopilot")).toBe(false);
  });
  it("новые ключи и старые дают то же меню: пункт есть тогда и только тогда, когда он в списке роли и ключ разрешён", () => {
    const old = { ai: "autopilot", content: "marketing", ads: "marketing" } as const;
    for (const who of [OWNER, EXECUTOR, HS_MANAGER, POLAR_ADMIN, SMM, MASTER, VIEWER]) {
      const m = MENU_V2[roleKey(who)];
      const listed = [...m.main, ...m.more];
      const shown = [...menuV2(roleKey(who), visibleNav(who), "all").main, ...menuV2(roleKey(who), visibleNav(who), "all").more].map((i) => i.id);
      for (const id of ["ai", "content", "ads"] as const) {
        const byNew = can(who, `nav.${id}` as never);
        const byOld = can(who, `nav.${old[id]}` as never);
        // что нового ключа нет — пункт не должен показываться по старому
        if (!byNew) expect(shown.includes(id) && !listed.includes(id), `${who.job} ${id}`).toBe(false);
        // там, где роль вообще видит пункт в меню, оба ключа согласны
        if (listed.includes(id)) expect(byNew, `${who.job} ${id}`).toBe(byOld);
      }
    }
  });
});

describe("меню каждой роли (§3.2)", () => {
  it("владелец (Глеб): 4 пункта, остальное в «Ещё»", () => {
    expect(main(OWNER)).toEqual(["Сегодня", "Клиенты", "Деньги", "Что сделал ИИ"]);
    expect(labels(menuV2("owner", visibleNav(OWNER), "all").more)).toEqual(["Контент", "Реклама", "Задачи", "Записи · Polar", "Заказы и сделки · HomeStory"]);
    expect(barV2("owner", visibleNav(OWNER), "all")).toEqual(["today", "clients", "plus", "money", "ai"]);
  });
  it("исполнитель (Николай): как владелец, «Все разделы» открыты", () => {
    expect(main(EXECUTOR)).toEqual(main(OWNER));
    expect(visibleNav(EXECUTOR)).toEqual(visibleNav(OWNER));
  });
  it("менеджер HomeStory: Сегодня · Клиенты · Заказы · Задачи; Деньги только с флагом", () => {
    expect(main(HS_MANAGER, "homestory")).toEqual(["Сегодня", "Клиенты", "Заказы и сделки · HomeStory", "Задачи"]);
    expect(main(HS_MANAGER_FIN, "homestory")).toEqual(["Сегодня", "Клиенты", "Заказы и сделки · HomeStory", "Задачи", "Деньги"]);
    expect(BOTTOM_BAR_V2.manager).toEqual(["today", "clients", "plus", "orders", "more"]);
  });
  it("админ Polar: Сегодня · Записи · Клиенты · Задачи", () => {
    expect(main(POLAR_ADMIN, "polar")).toEqual(["Сегодня", "Записи · Polar", "Клиенты", "Задачи"]);
    expect(BOTTOM_BAR_V2.admin).toEqual(["today", "bookings", "clients", "plus", "more"]);
  });
  it("SMM: Сегодня · Контент · Реклама · Задачи", () => {
    expect(main(SMM)).toEqual(["Сегодня", "Контент", "Реклама", "Задачи"]);
    expect(BOTTOM_BAR_V2.smm).toEqual(["today", "content", "plus", "ads", "more"]);
  });
  it("мастер: Сегодня · Задачи · Заказы", () => {
    expect(main(MASTER, "homestory")).toEqual(["Сегодня", "Задачи", "Заказы и сделки · HomeStory"]);
    expect(BOTTOM_BAR_V2.master).toEqual(["today", "tasks", "camera", "orders", "more"]);
  });
  it("наблюдатель: без денег, ИИ, контента и рекламы", () => {
    const m = main(VIEWER);
    for (const bad of ["Что сделал ИИ", "Контент", "Реклама", "Деньги"]) expect(m).not.toContain(bad);
  });
  it("ни у кого, кроме владельца, нет ИИ, и ни у кого нет «Ещё» с пунктами", () => {
    for (const who of [HS_MANAGER, POLAR_ADMIN, SMM, MASTER, VIEWER]) {
      expect(main(who)).not.toContain("Что сделал ИИ");
      expect(menuV2(roleKey(who), visibleNav(who), "all").more).toEqual([]);
    }
  });
});

describe("менеджер не видит денег, где не положено", () => {
  it("итоги денег по многим клиентам и сделкам: владелец, исполнитель и тот, у кого есть флаг «Видит деньги»", () => {
    for (const who of [OWNER, EXECUTOR, HS_MANAGER_FIN]) expect(seesTotals(who), who.job).toBe(true);
    for (const who of [HS_MANAGER, POLAR_ADMIN, SMM, MASTER, VIEWER, null, undefined]) expect(seesTotals(who as never)).toBe(false);
  });
  it("суммы своих заказов менеджеру остаются (D-42), мастеру и SMM скрыты", () => {
    expect(seesMoney(HS_MANAGER)).toBe(true);
    expect(seesMoney(SMM)).toBe(false);
    expect(seesMoney(MASTER)).toBe(false);
  });
  it("раздел «Деньги»: нужен флаг; реклама как деньги у менеджера закрыта пунктом меню, а не только страницей", () => {
    expect(can(HS_MANAGER, "nav.money")).toBe(false);
    expect(can(HS_MANAGER_FIN, "nav.money")).toBe(true);
    expect(can(HS_MANAGER, "finance.read")).toBe(false);
    expect(can(HS_MANAGER, "finance.write")).toBe(false);
  });
});
