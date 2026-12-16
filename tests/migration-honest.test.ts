/**
 * «Переезд из Битрикса» и «Каналы»: только настоящие данные. Даты плана выводятся из фактов (первый прогон / сегодня), статусы шагов
 * и таблицы «куда переезжает» — из прогонов, ящика и каналов (не «Пока в Битриксе»), «кто отметил» — из сохранённых отметок, в страницах
 * нет выдуманных людей и адресов из макета.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const { box } = vi.hoisted(() => ({ box: { s: null as Record<string, unknown> | null } }));
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
vi.mock("@/lib/auth", async (orig) => {
  const a = await orig<typeof import("@/lib/auth")>();
  return { ...a, getSession: async () => box.s, requireSession: async () => { if (!box.s) throw new a.HttpError(401, "Нужно войти"); return box.s as never; } };
});

let dbm: typeof import("@/lib/db");
let MIG: typeof import("@/lib/import/bitrix/migration");
const db = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "";
const owner = () => ({ userId: ownerId, role: "owner", name: "Тест Владелец", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true }, features: {}, job: "owner" });
const NOW = new Date("2026-12-16T10:00:00Z");

/** Имена и адреса из макета, которых в живых страницах быть не должно. */
const INVENTED = ["Анна Б.", "Анна Берзиня", "Ирина", "Кристине", "Марта Л.", "Дмитрий З.", "Роберт", "Лиене", "info@homestory.lv", "@homestory.riga", "Адрес назовёт владелец", "11 дек", "homestory.lv", "polarclub.lv"];

async function run(status: string, mode: "full" | "delta" = "full", at = NOW) {
  await db().insert(S().bitrixExportRuns).values({ mode, status: status as never, createdAt: at, startedAt: at, finishedAt: status === "done" ? at : null, userId: ownerId } as never);
}
async function account(channel: string, business: "homestory" | "polar", o: { inBitrix?: boolean; status?: string } = {}) {
  await db().insert(S().channelAccounts).values({ channel: channel as never, business, externalId: `${channel}-${business}`, display: `${channel}-${business}`, status: (o.status ?? "connected") as never, inBitrix: o.inBitrix ?? false });
}
async function mailBox() {
  await db().insert(S().integrationCredentials).values({ provider: "mail_box" as never, business: "homestory", label: "box", authMode: "app_password" as never, status: "active" as never });
}

beforeEach(async () => {
  dbm = await import("@/lib/db");
  MIG = await import("@/lib/import/bitrix/migration");
  await resetDb();
  (await import("@/lib/settings")).clearSettingsCache();
  await db().execute(sql`truncate bitrix_export_runs`);
  const [o] = await db().insert(S().users).values({ email: "owner@example.test", name: "Тест Владелец", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  box.s = owner();
});

describe("даты плана — только из фактов", () => {
  it("нет плана и прогонов: старт — сегодня (не настоящий), остальные даты пусты, «день N» нет", async () => {
    const st = await MIG.migrationState(NOW);
    expect(st.plan).toEqual({ startDay: "2026-12-16", whatsappDay: "", finalDay: "", offDay: "" });
    expect(st.startFrom).toBe("today");
    expect(st.day).toBeNull();
    expect(await MIG.navMigration()).toBeNull();
    expect(st.steps.find((s) => s.id === "whatsapp")).toMatchObject({ date: null, status: "wait" });
    expect(st.steps.find((s) => s.id === "finalExport")).toMatchObject({ date: null, status: "wait" });
    expect(st.steps.find((s) => s.id === "off")).toMatchObject({ date: null, status: "wait" });
  });
  it("старт — дата первого прогона; «день N» считается от него, всего неизвестно, пока не назначено выключение", async () => {
    await run("done", "full", new Date("2026-12-11T08:00:00Z"));
    await run("done", "delta", new Date("2026-12-14T08:00:00Z"));
    const st = await MIG.migrationState(NOW);
    expect(st.startFrom).toBe("run");
    expect(st.plan.startDay).toBe("2026-12-11");
    expect(st.day).toEqual({ day: 6, total: null });
    await MIG.savePlan({ startDay: "2026-12-11", whatsappDay: "", finalDay: "", offDay: "2026-12-24" });
    const st2 = await MIG.migrationState(NOW);
    expect(st2.startFrom).toBe("saved");
    expect(st2.day).toEqual({ day: 6, total: 14 });
  });
  it("даты можно оставить пустыми, порядок назначенных обязателен", () => {
    expect(MIG.planError({ startDay: "2026-12-11", whatsappDay: "", finalDay: "", offDay: "" })).toBeNull();
    expect(MIG.planError({ startDay: "2026-12-11", whatsappDay: "", finalDay: "2026-12-20", offDay: "2026-12-19" })).toBe("migration.err.planOrder");
    expect(MIG.planError({ startDay: "2026-02-31", whatsappDay: "", finalDay: "", offDay: "" })).toBe("migration.err.planDate");
  });
});

describe("статусы шагов — только из фактов", () => {
  const first = async () => (await MIG.migrationState(NOW)).steps.find((s) => s.id === "firstExport")!.status;
  it("«Первая выгрузка»: нет прогона / идёт / ошибка / готово", async () => {
    expect(await first()).toBe("next");
    await run("running");
    expect(await first()).toBe("now");
    await db().execute(sql`truncate bitrix_export_runs`);
    await run("failed");
    expect(await first()).toBe("failed");
    await db().execute(sql`truncate bitrix_export_runs`);
    await run("done");
    expect(await first()).toBe("done");
  });
  it("«Почта переключена»: «Ждём», пока нет подключённого ящика", async () => {
    const mail = async () => (await MIG.migrationState(NOW)).steps.find((s) => s.id === "mail")!.status;
    expect(await mail()).toBe("wait");
    await mailBox();
    expect(await mail()).toBe("done");
  });
  it("«Instagram и Messenger»: «Готово» только при подключённых и не «Пока в Битриксе»", async () => {
    const meta = async () => (await MIG.migrationState(NOW)).steps.find((s) => s.id === "meta")!.status;
    expect(await meta()).toBe("wait");
    await account("instagram", "homestory"); await account("instagram", "polar");
    expect(await meta()).toBe("wait"); // Messenger не подключён
    await account("messenger", "homestory", { status: "attention", inBitrix: true });
    expect(await meta()).toBe("wait"); // нет права на сообщения, всё ещё в Битриксе
    await db().update(S().channelAccounts).set({ status: "connected" }).where(eq(S().channelAccounts.channel, "messenger"));
    expect(await meta()).toBe("wait"); // подключён, но помечен «Пока в Битриксе»
    await db().update(S().channelAccounts).set({ inBitrix: false }).where(eq(S().channelAccounts.channel, "messenger"));
    expect(await meta()).toBe("done");
  });
});

describe("таблица «куда переезжает»", () => {
  const routes = async () => Object.fromEntries((await MIG.migrationState(NOW)).routes.map((r) => [r.id, r.status]));
  it("без подключений ничего не «Готово»", async () => {
    expect(await routes()).toEqual({ whatsapp: "day", instagram: "meta", facebook: "meta", form: "later", widget: "later", chat: "later" });
  });
  it("Instagram / Messenger «Готово» только подключённые и не «Пока в Битриксе»", async () => {
    await account("instagram", "homestory", { inBitrix: true }); await account("instagram", "polar", { inBitrix: true });
    await account("messenger", "homestory", { status: "attention" });
    expect(await routes()).toMatchObject({ instagram: "meta", facebook: "meta" });
    await db().update(S().channelAccounts).set({ inBitrix: false });
    await db().update(S().channelAccounts).set({ status: "connected" });
    expect(await routes()).toMatchObject({ instagram: "done", facebook: "done" });
  });
  it("форма и виджет сайта «Готово» только если формы сайта настроены", async () => {
    await db().insert(S().trackingSites).values({ business: "homestory", domain: "example.test", siteKey: "k1" } as never);
    expect(await routes()).toMatchObject({ form: "done", widget: "done" });
  });
});

describe("чек-лист и «выгрузок ещё не было»", () => {
  it("«кто» нигде не зашито: пункт без отметки пуст, отметка хранит имя и время, прочее не придумывается", async () => {
    const st = await MIG.migrationState(NOW);
    expect(st.checklist.every((c) => c.at === null && c.by === null && c.byName === null)).toBe(true);
    expect(Object.keys(st.checklist[0]).sort()).toEqual(["at", "auto", "by", "byName", "id"]);
    await MIG.setChecklist("unlink", true, { userId: ownerId, name: "Тест Владелец" });
    const after = (await MIG.migrationState(NOW)).checklist.find((c) => c.id === "unlink")!;
    expect(after).toMatchObject({ by: ownerId, byName: "Тест Владелец" });
    expect(after.at).toBeTruthy();
  });
  it("пока выгрузка идёт — видна сводка последнего прогона, а не «ещё не было»", async () => {
    expect((await MIG.migrationState(NOW)).lastRun).toBeNull();
    await run("running");
    const st = await MIG.migrationState(NOW);
    expect(st.lastExportAt).toBeNull();
    expect(st.lastRun).toMatchObject({ status: "running", mode: "full" });
    const { default: Page } = await import("@/app/(app)/settings/migration/page");
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("Выгрузок ещё не было");
    expect(html).toContain("Последняя выгрузка: Идёт");
  });
});

describe("в страницах нет выдуманного из макета", () => {
  it("«Переезд из Битрикса» и «Каналы» без имён и адресов из макета, пустые даты — «не назначено», почта — «подключить в Почте»", async () => {
    const { default: Mig } = await import("@/app/(app)/settings/migration/page");
    const mig = renderToStaticMarkup(await Mig());
    for (const bad of INVENTED) expect(mig, bad).not.toContain(bad);
    expect(mig).toContain("не назначено");
    expect(mig).not.toMatch(/День \d+ из/);
    const { default: Ch } = await import("@/app/(app)/settings/channels/page");
    const ch = renderToStaticMarkup(await Ch({ searchParams: Promise.resolve({}) }));
    for (const bad of INVENTED) expect(ch, bad).not.toContain(bad);
    expect(ch).toContain("Ящик не подключён — подключить в Почте");
    // «Готово» в таблице «куда переезжает» нет: ничего не подключено
    const table = mig.slice(mig.indexOf("data-migration-routes"), mig.indexOf("data-migration-moved"));
    expect(table).not.toContain("Готово");
  });
});
