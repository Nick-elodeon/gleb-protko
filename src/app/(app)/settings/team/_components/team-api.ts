/** Запросы экрана «Команда»: без исключений, с признаком «нужен код» (смена доступа под кодом из приложения). */
export type Raw<T = Record<string, unknown>> = { ok: boolean; status: number; data: T & { error?: string; stepUp?: boolean; code?: string } };

export async function raw<T = Record<string, unknown>>(url: string, method: string, body?: unknown): Promise<Raw<T>> {
  try {
    const r = await fetch(url, { method, credentials: "same-origin", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { ok: r.ok, status: r.status, data: (await r.json().catch(() => ({}))) as Raw<T>["data"] };
  } catch { return { ok: false, status: 0, data: { error: "" } as Raw<T>["data"] }; }
}
export const needsCode = (r: Raw) => r.status === 403 && r.data.stepUp === true;

export type Biz = "polar" | "homestory";
export type Job = "owner" | "admin" | "manager" | "master" | "smm";
export type Role = "owner" | "manager" | "staff" | "viewer";
export type Flags = { finance: boolean; health: boolean; export: boolean; approve: boolean };
export const roleForJob = (j: Job): Role => (j === "owner" ? "owner" : j === "master" || j === "smm" ? "staff" : "manager");
export const JOB_ORDER: Job[] = ["admin", "manager", "master", "smm", "owner"];
export const ALL_BIZ: Biz[] = ["polar", "homestory"];

export type Sections = { allow: string[]; grant?: string[] } | null;
export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export const DAY_KEYS: DayKey[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export type ShiftCfg = { mode: "business" | "own"; week: Partial<Record<DayKey, [string, string] | null>>; vacations: { from: string; to: string }[] };
export const NO_SHIFT: ShiftCfg = { mode: "business", week: {}, vacations: [] };
/** What the «Сейчас» column shows. `until` is «HH:MM» for a shift, a local date for a vacation. */
export type NowState = { state: "on" | "off" | "vacation" | "disabled" | "invited"; until?: string };
export type PresetInfo = { id: string; label: string; job: Job; businesses: Biz[]; flags: Flags; sections: Sections; invitable: boolean };

export type Person = {
  id: string; email: string; name: string; role: Role; job: Job; businesses: Biz[]; active: boolean; flags: Flags; approveLimitCents: number | null;
  telegramLinked: boolean; locale: "ru" | "lv"; lastLoginAt: string | null; disabledAt: string | null; workTotal: number;
  sections: Sections; shift: ShiftCfg; now: NowState;
};
export type InviteItem = {
  id: string; kind: "join" | "reset"; status: "pending" | "accepted" | "revoked" | "expired"; nameHint: string; job: string; businesses: Biz[]; locale: string;
  createdAt: string; expiresAt: string; acceptedAt: string | null; revokedAt: string | null;
  createdByName: string | null; acceptedUserName: string | null; revokedByName: string | null;
  channel: string; contact: string; sentAt: string | null; sendCount: number; sendError: string | null; preset: string | null;
};
export type AccessView = { lines: { id: string; on: boolean; text: string }[]; menu: string[] };

/** Message keys of the section names (the same words as the menu). */
export const SECTION_NAMES: Record<string, string> = {
  inbox: "team.menu.inbox", clients: "team.menu.clients", bookings: "team.menu.bookings", tasks: "team.menu.tasks", orders: "team.menu.orders",
  money: "team.menu.money", marketing: "team.menu.marketing", content: "team.menu.content", ads: "team.menu.ads", settings: "team.menu.settings",
};
