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

export type Person = {
  id: string; email: string; name: string; role: Role; job: Job; businesses: Biz[]; active: boolean; flags: Flags; approveLimitCents: number | null;
  telegramLinked: boolean; locale: "ru" | "lv"; lastLoginAt: string | null; disabledAt: string | null; workTotal: number;
};
export type InviteItem = {
  id: string; kind: "join" | "reset"; status: "pending" | "accepted" | "revoked" | "expired"; nameHint: string; job: string; businesses: Biz[]; locale: string;
  createdAt: string; expiresAt: string; acceptedAt: string | null; revokedAt: string | null;
  createdByName: string | null; acceptedUserName: string | null; revokedByName: string | null;
};
export type AccessView = { lines: { id: string; on: boolean; text: string }[]; menu: string[] };
