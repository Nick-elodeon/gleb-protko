/**
 * Polar ← Altegio: the full import («Загрузить всё из Altegio») and the nightly reconcile (0029).
 *
 * One run = `altegio_import_runs` row. The steps go in order (ALTEGIO_IMPORT_STEPS); a step works page by page and the cursor is saved
 * after EVERY page, so a stopped run (a limit, a deploy, an error) continues from the page where it stopped. A worker job works for a
 * limited time and re-queues itself.
 *
 * Every entity is idempotent by its Altegio id: clients (`polar_client_cards.altegio_client_id` + `contacts.altegio_client_id`, merged with an
 * existing contact by the E.164 phone), services and products (`price_items.altegio_*`), staff, resources and reference lists, records
 * (`bookings.id`), memberships (`passes.altegio_abonement_id`), gift cards (`certificates.altegio_certificate_id`), money
 * (`payments.client_key` / `expenses.client_key` = `altegio:tx:<id>`).
 *
 * NOTHING GOES OUT: the import writes rows only. No notifications, automations, e-mails, Telegram, AI. Records are written with
 * `historic` (`bookings.raw.historic`): the conversion scan (Meta CAPI / Google) and the lead linking skip them.
 */
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { findOrCreateContact, normalizePhone } from "@/lib/crm/service";
import { recomputeContactStats } from "@/lib/crm/stats";
import { toCents } from "@/lib/money";
import { getSetting, setSetting } from "@/lib/settings";
import type { PassType, PolarResource, PolarService } from "@/lib/settings-defaults";
import type { AltegioImportCounts, AltegioImportCursor, AltegioImportError, AltegioImportRun, AltegioImportStep, PolarDirectoryKind } from "@/lib/db/schema/altegio";
import { ALTEGIO_IMPORT_STEPS } from "@/lib/db/schema/altegio";
import { upsertAltegioRecord, type AltegioRecord } from "@/lib/sync";
import { t } from "@/i18n";
import { AltegioError, altegioCall, altegioDate, altegioDay, num, requestsSent } from "./client";
import { altegioCreds, type AltegioCreds } from "./creds";
import { errorLine } from "./words";

/** Records and money of Polar are moved from this day (the panel works for Polar since June 2026). */
export const HISTORY_SINCE = "2026-06-01";
/** Records ahead. */
export const FORWARD_DAYS = 60;
/** The nightly reconcile looks this far back. */
export const NIGHTLY_DAYS = 7;
export const PAGE_CLIENTS = 30; // GET /clients/{id}: at most 30 a page
export const PAGE = 200;
export const LOYALTY_BATCH = 20;

const R = () => schema.altegioImportRuns;
const tz = () => env().TZ_BUSINESS;
const dayOf = (d: Date) => formatInTimeZone(d, tz(), "yyyy-MM-dd");
const loc = (c: AltegioCreds) => encodeURIComponent(c.companyId);

// ------------------------------------------------------------------ Altegio shapes (fields we read)

type AClient = {
  id: number; name?: string; surname?: string; phone?: string; email?: string; birth_date?: string; gender_id?: number; gender?: string; sex?: string;
  categories?: { id?: number; title?: string }[]; discount?: number; comment?: string; balance?: number; spent?: number; paid?: number; visits?: number;
  first_visit_date?: string; last_visit_date?: string; sold_amount?: number; visits_count?: number; last_change_date?: string;
};
type AService = { id: number; title?: string; booking_title?: string; category_id?: number; price_min?: number; price_max?: number; duration?: number; active?: number; resources?: number[] };
type AStaff = { id: number; name?: string; specialization?: string; position?: { id?: number; title?: string } | []; fired?: number; hidden?: number; status?: number };
type AResource = { id: number; title?: string; instances?: { id: number; title?: string; resource_id?: number }[] };
type AStatus = { id?: number; slug?: string; title?: string };
type AAbonement = {
  id: number; number?: string; balance_string?: string; created_date?: string; activated_date?: string; expiration_date?: string; is_frozen?: boolean;
  is_united_balance?: boolean; united_balance_services_count?: number; goods_transaction_id?: number; status?: AStatus;
  balance_container?: { links?: { count?: number }[] }; type?: { id?: number; title?: string; cost?: number; balance_container?: { links?: { count?: number }[] }; united_balance_services_count?: number };
};
type ACertificate = { id: number; number?: string; balance?: number; default_balance?: number; type_id?: number; type?: { id?: number; title?: string; balance?: number }; status?: AStatus; created_date?: string; expiration_date?: string; goods_transaction_id?: number };
type ATransaction = {
  id: number; document_id?: number; date?: string; amount?: number | string; comment?: string; expense?: { id?: number; title?: string }; account?: { id?: number; title?: string };
  client?: { id?: number; name?: string; phone?: string } | []; master?: { id?: number; title?: string } | []; supplier?: { id?: number; title?: string } | [];
  record_id?: number; visit_id?: number; sold_item_id?: number; sold_item_type?: string | null; last_change_date?: string; deleted?: boolean;
};
type AGoodsTx = { id: number; document_id?: number; type_id?: number; type?: string; good?: { id?: number; title?: string }; amount?: number; cost?: number; cost_per_unit?: number; discount?: number; client?: { id?: number } | []; master?: { id?: number } | []; loyalty_abonement_id?: number; loyalty_certificate_id?: number };

const obj = <T extends object>(v: T | [] | null | undefined): Partial<T> => (v && !Array.isArray(v) ? v : {});

// ------------------------------------------------------------------ run state

export type RunCtx = { run: AltegioImportRun; creds: AltegioCreds; counts: AltegioImportCounts; errors: AltegioImportError[]; touched: Set<string>; resourceKeys: Set<string> };
const bump = (c: RunCtx, k: keyof AltegioImportCounts, n = 1) => { c.counts[k] = (c.counts[k] ?? 0) + n; };

function errorOf(step: string, e: unknown): AltegioImportError {
  const code = e instanceof AltegioError ? e.code : "internal";
  // `detail` names the Altegio path only (no query: no phones, no keys)
  return { at: new Date().toISOString(), step, code, ...(e instanceof AltegioError ? { detail: e.path.replace(/\d{3,}/g, ":id") } : {}) };
}

/** Start a run (or return the one already queued / running of the same kind). */
export async function createRun(kind: "full" | "nightly", startedBy: string | null, now = new Date()): Promise<AltegioImportRun> {
  const [open] = await db().select().from(R()).where(and(eq(R().kind, kind), inArray(R().status, ["queued", "running"]))).limit(1);
  if (open) return open;
  const since = kind === "full" ? HISTORY_SINCE : dayOf(new Date(now.getTime() - NIGHTLY_DAYS * 86_400_000));
  const until = dayOf(new Date(now.getTime() + FORWARD_DAYS * 86_400_000));
  const [row] = await db().insert(R()).values({ kind, status: "queued", sinceDay: since, untilDay: until, startedBy, cursor: { step: "directory", page: 1 } }).returning();
  return row;
}

/** The last failed full run continues from its cursor instead of starting from zero. */
export async function resumeOrCreateFull(startedBy: string | null): Promise<AltegioImportRun> {
  const [last] = await db().select().from(R()).where(eq(R().kind, "full")).orderBy(sql`${R().createdAt} desc`).limit(1);
  if (last && last.status === "failed") {
    // the errors were about the stopped attempt: the owner sees only what happens now
    const [row] = await db().update(R()).set({ status: "queued", finishedAt: null, errors: [] }).where(eq(R().id, last.id)).returning();
    return row;
  }
  return createRun("full", startedBy);
}

async function save(c: RunCtx, patch: Partial<AltegioImportRun> = {}) {
  const [row] = await db().update(R()).set({ counts: c.counts, errors: c.errors.slice(-50), heartbeatAt: new Date(), ...patch }).where(eq(R().id, c.run.id)).returning();
  c.run = row;
}

/**
 * Work on a run until it is done or the time budget is used. Returns `more: true` when the run must continue (the worker re-queues it).
 * A request error of a page keeps the cursor on that page: the run is `failed` and the next start continues there.
 */
export async function runImport(runId: string, o: { budgetMs?: number } = {}): Promise<{ status: string; more: boolean }> {
  const [run] = await db().select().from(R()).where(eq(R().id, runId));
  if (!run || run.status === "done") return { status: run?.status ?? "missing", more: false };
  const creds = await altegioCreds();
  if (!creds || !creds.userToken) {
    const errors = [...run.errors, { at: new Date().toISOString(), step: run.cursor.step, code: "not_connected" }];
    await db().update(R()).set({ status: "failed", errors, finishedAt: new Date() }).where(eq(R().id, runId));
    return { status: "failed", more: false };
  }
  const resources = await getSetting("polar.resources");
  const c: RunCtx = { run, creds, counts: { ...run.counts }, errors: [...run.errors], touched: new Set(), resourceKeys: new Set(resources.map((r) => r.key)) };
  const started = Date.now(), budget = o.budgetMs ?? 10 * 60_000, req0 = requestsSent();
  await save(c, { status: "running", startedAt: run.startedAt ?? new Date() });
  let cursor: AltegioImportCursor = { ...run.cursor };
  try {
    while (cursor.step !== "finish") {
      if (Date.now() - started > budget) {
        await flushTouched(c);
        c.counts.requests = (c.counts.requests ?? 0) + (requestsSent() - req0);
        await save(c, { cursor });
        return { status: "running", more: true };
      }
      const r = await STEPS[cursor.step](c, cursor);
      cursor = r.done ? { step: nextStep(cursor.step), page: 1 } : r.next;
      await save(c, { cursor });
    }
    await flushTouched(c);
    c.counts.requests = (c.counts.requests ?? 0) + (requestsSent() - req0);
    await save(c, { status: "done", finishedAt: new Date(), cursor });
    return { status: "done", more: false };
  } catch (e) {
    await flushTouched(c).catch(() => undefined);
    if (!(e instanceof AltegioError)) console.error("[altegio-import]", cursor.step, e instanceof Error ? e.name : "error");
    c.errors.push(errorOf(cursor.step, e));
    c.counts.requests = (c.counts.requests ?? 0) + (requestsSent() - req0);
    await save(c, { status: "failed", finishedAt: new Date(), cursor });
    return { status: "failed", more: false };
  }
}

const nextStep = (s: AltegioImportStep): AltegioImportStep => ALTEGIO_IMPORT_STEPS[Math.min(ALTEGIO_IMPORT_STEPS.indexOf(s) + 1, ALTEGIO_IMPORT_STEPS.length - 1)];
type StepResult = { done: true } | { done: false; next: AltegioImportCursor };
const STEPS: Record<AltegioImportStep, (c: RunCtx, cur: AltegioImportCursor) => Promise<StepResult>> = {
  directory: stepDirectory,
  clients: stepClients,
  client_stats: stepClientStats,
  records: stepRecords,
  loyalty: stepLoyalty,
  transactions: stepTransactions,
  goods: stepGoods,
  finish: async () => ({ done: true }),
};

async function flushTouched(c: RunCtx) {
  for (const id of c.touched) await recomputeContactStats(id);
  c.touched.clear();
}

/** A reference list that Altegio may refuse (rights of the user): the error is noted, the import goes on. */
async function soft<T>(c: RunCtx, step: string, f: () => Promise<T>): Promise<T | null> {
  try { return await f(); } catch (e) {
    if (e instanceof AltegioError && (e.code === "forbidden" || e.code === "not_found" || e.code === "bad")) { c.errors.push(errorOf(step, e)); return null; }
    throw e;
  }
}

// ------------------------------------------------------------------ 1. reference lists, services, staff, resources, products

async function dir(kind: PolarDirectoryKind, altegioId: unknown, title: string, data: Record<string, unknown>, raw: unknown) {
  const row = { kind, altegioId: String(altegioId), title: title.slice(0, 300), data, raw: (raw ?? {}) as Record<string, unknown>, syncedAt: new Date() };
  await db().insert(schema.polarDirectory).values(row).onConflictDoUpdate({ target: [schema.polarDirectory.kind, schema.polarDirectory.altegioId], set: row });
}

async function stepDirectory(c: RunCtx): Promise<StepResult> {
  const L = loc(c.creds);
  const location = await soft(c, "location", () => altegioCall<{ id?: number; title?: string; main_group_id?: number; timezone_name?: string }>(c.creds, "GET", `/locations/${L}`));
  if (location?.data) await dir("location", c.creds.companyId, location.data.title ?? "", { chainId: location.data.main_group_id ?? null, timezone: location.data.timezone_name ?? null }, location.data);

  const accounts = await soft(c, "accounts", () => altegioCall<{ id: number; title?: string; type?: number }[]>(c.creds, "GET", `/accounts/${L}`));
  for (const a of accounts?.data ?? []) await dir("account", a.id, a.title ?? "", { cash: Number(a.type) === 0 }, a);

  const methods = await soft(c, "payment_methods", () => altegioCall<{ payment_methods?: { id: number; name?: string; slug?: string | null; default_account_id?: number }[] }>(c.creds, "GET", `/locations/${L}/payment_methods`));
  for (const m of methods?.data?.payment_methods ?? []) await dir("payment_method", m.id, m.name ?? "", { slug: m.slug ?? null, accountId: m.default_account_id ?? null }, m);

  const items = await soft(c, "expense_items", () => altegioCall<{ id: number; title?: string }[]>(c.creds, "GET", `/references/expenses/${L}`));
  for (const x of items?.data ?? []) await dir("expense_item", x.id, x.title ?? "", {}, x);

  const cats = await soft(c, "service_categories", () => altegioCall<{ id: number; title?: string; weight?: number }[]>(c.creds, "GET", `/service_categories/${L}`));
  const catTitle = new Map<number, string>();
  for (const x of cats?.data ?? []) { catTitle.set(x.id, x.title ?? ""); await dir("service_category", x.id, x.title ?? "", { weight: x.weight ?? 0 }, x); }

  // resources first: services refer to them
  const res = await soft(c, "resources", () => altegioCall<AResource[]>(c.creds, "GET", `/resources/${L}`));
  if (res?.data) await importResources(c, res.data);

  const services = await soft(c, "services", () => altegioCall<AService[]>(c.creds, "GET", `/services/${L}`));
  if (services?.data) await importServices(c, services.data, catTitle);

  const staff = await soft(c, "staff", () => altegioCall<AStaff[]>(c.creds, "GET", `/locations/${L}/team_members`));
  for (const s of staff?.data ?? []) {
    const row = {
      altegioStaffId: String(s.id), name: (s.name ?? "").slice(0, 200), position: (obj(s.position).title ?? "").slice(0, 200), specialization: (s.specialization ?? "").slice(0, 200),
      active: !Number(s.fired) && !Number(s.hidden), raw: s as unknown as Record<string, unknown>, syncedAt: new Date(),
    };
    await db().insert(schema.polarStaff).values(row).onConflictDoUpdate({ target: schema.polarStaff.altegioStaffId, set: row });
    bump(c, "staff");
  }

  const types = await soft(c, "membership_types", () => altegioCall<AAbonement["type"][]>(c.creds, "GET", `/locations/${L}/loyalty/membership_types/search`, { query: { page: 1, count: 200 } }));
  if (types?.data) await importPassTypes(types.data.filter((x): x is NonNullable<typeof x> => Boolean(x?.id)));

  const gtypes = await soft(c, "gift_card_types", () => altegioCall<{ id: number; title?: string; balance?: number; expiration_days?: number }[]>(c.creds, "GET", `/locations/${L}/loyalty/gift_card_types/search`, { query: { page: 1, count: 200 } }));
  for (const g of gtypes?.data ?? []) await dir("gift_card_type", g.id, g.title ?? "", { nominal: num(g.balance) }, g);

  const goods = await soft(c, "products", () => altegioCall<{ good_id: number; title?: string; category?: string; cost?: number; unit_short_title?: string; article?: string }[]>(c.creds, "GET", `/locations/${L}/products`));
  for (const g of goods?.data ?? []) {
    if (!g.good_id) continue;
    const row = {
      business: "polar" as const, group: (g.category || t("altegio.catalog.products")).slice(0, 120), name: (g.title ?? "").slice(0, 300) || `#${g.good_id}`,
      unit: (g.unit_short_title ?? "").slice(0, 20) || t("altegio.catalog.unitPiece"), price: num(g.cost).toFixed(2), active: true, altegioGoodId: String(g.good_id),
      raw: g as unknown as Record<string, unknown>,
    };
    await db().insert(schema.priceItems).values(row).onConflictDoUpdate({ target: schema.priceItems.altegioGoodId, targetWhere: sql`${schema.priceItems.altegioGoodId} is not null`, set: row });
    bump(c, "products");
  }
  return { done: true };
}

/** Resources (4 baths) → the schedule resources of Polar (`polar.resources`, keys `alt_<instance id>`); the panel's own keys stay. */
export async function importResources(c: Pick<RunCtx, "counts" | "resourceKeys">, list: AResource[]) {
  const cur = await getSetting("polar.resources");
  const next: PolarResource[] = [...cur];
  for (const r of list) {
    await dir("resource", r.id, r.title ?? "", { instances: (r.instances ?? []).map((i) => i.id) }, r);
    const instances = r.instances?.length ? r.instances : [{ id: r.id, title: r.title }];
    for (const i of instances) {
      const key = `alt_${i.id}`;
      const name = (i.title || r.title || key).slice(0, 80);
      const at = next.findIndex((x) => x.key === key);
      if (at >= 0) next[at] = { ...next[at], name }; else next.push({ key, name, capacity: 1 });
      c.resourceKeys.add(key);
      c.counts.resources = (c.counts.resources ?? 0) + 1;
    }
  }
  if (JSON.stringify(next) !== JSON.stringify(cur)) await setSetting("polar.resources", next);
}

/** Services → the Polar price list (`price_items`) and the bookable services of the schedule (`polar.services`, keys `alt_<id>`). */
async function importServices(c: RunCtx, list: AService[], catTitle: Map<number, string>) {
  const resources = await getSetting("polar.resources");
  const cur = await getSetting("polar.services");
  const next: PolarService[] = [...cur];
  for (const s of list) {
    const title = (s.title || s.booking_title || `#${s.id}`).slice(0, 300);
    const durationMin = s.duration ? Math.max(5, Math.round(Number(s.duration) / 60)) : null;
    const row = {
      business: "polar" as const, group: (catTitle.get(Number(s.category_id)) || t("altegio.catalog.services")).slice(0, 120), name: title,
      unit: t("altegio.catalog.unitSession"), price: num(s.price_min ?? s.price_max).toFixed(2), active: s.active === undefined ? true : Number(s.active) === 1,
      altegioServiceId: String(s.id), durationMin, raw: s as unknown as Record<string, unknown>,
    };
    await db().insert(schema.priceItems).values(row).onConflictDoUpdate({ target: schema.priceItems.altegioServiceId, targetWhere: sql`${schema.priceItems.altegioServiceId} is not null`, set: row });
    bump(c, "services");
    const own = (s.resources ?? []).map((id) => `alt_${id}`).find((k) => resources.some((r) => r.key === k));
    const byName = resources.find((r) => title.toLowerCase().includes(r.name.toLowerCase()) || r.name.toLowerCase().includes(title.toLowerCase()));
    const resourceKey = own ?? byName?.key ?? resources.find((r) => r.key.startsWith("alt_"))?.key ?? resources[0]?.key ?? "";
    const svc: PolarService = { key: `alt_${s.id}`, name: title.slice(0, 80), resourceKey, durationMin: durationMin ?? 60, price: s.price_min !== undefined ? num(s.price_min) : null };
    const at = next.findIndex((x) => x.key === svc.key);
    if (at >= 0) next[at] = { ...svc, resourceKey: next[at].resourceKey || svc.resourceKey }; else if (resourceKey) next.push(svc);
  }
  if (JSON.stringify(next) !== JSON.stringify(cur)) await setSetting("polar.services", next);
}

const linksCount = (b?: { links?: { count?: number }[] }) => (b?.links ?? []).reduce((s, l) => s + num(l.count), 0);

/** Membership types → reference list + the pass types of Polar (`polar.passTypes`, keys `alt_<id>`). */
async function importPassTypes(list: NonNullable<AAbonement["type"]>[]) {
  const cur = await getSetting("polar.passTypes");
  const next: PassType[] = [...cur];
  for (const x of list) {
    const raw = x as Record<string, unknown>;
    const sessions = num(x.united_balance_services_count) || linksCount(x.balance_container);
    const period = num(raw.period), unit = num(raw.period_unit_id); // 1 day, 2 week, 3 month, 4 year (Altegio)
    const validDays = period > 0 ? Math.round(period * ({ 1: 1, 2: 7, 3: 30, 4: 365 } as Record<number, number>)[unit || 1] || period) : 0;
    await dir("membership_type", x.id, x.title ?? "", { sessions, validDays, price: num(x.cost) }, x);
    const pt: PassType = { key: `alt_${x.id}`, title: (x.title ?? "").slice(0, 80) || `#${x.id}`, sessions: sessions || 1, validDays: validDays || 90, price: x.cost !== undefined ? num(x.cost) : null };
    const at = next.findIndex((p) => p.key === pt.key);
    if (at >= 0) next[at] = pt; else next.push(pt);
  }
  if (JSON.stringify(next) !== JSON.stringify(cur)) await setSetting("polar.passTypes", next);
}

// ------------------------------------------------------------------ 2. clients

const genderOf = (c: AClient): string | null => {
  const id = Number(c.gender_id);
  if (id === 1) return "male";
  if (id === 2) return "female";
  const g = (c.gender ?? c.sex ?? "").toLowerCase();
  return /^m|муж|vīr/.test(g) ? "male" : /^f|жен|siev/.test(g) ? "female" : null;
};

/** The contact of an Altegio client: by `altegio_client_id`, else the same E.164 phone / e-mail (merge), else a new Polar contact. */
export async function contactForClient(cl: { id?: number; name?: string; surname?: string; phone?: string; email?: string }): Promise<string | null> {
  const C = schema.contacts;
  if (cl.id) {
    const [hit] = await db().select({ id: C.id, businesses: C.businesses }).from(C).where(eq(C.altegioClientId, String(cl.id))).limit(1);
    if (hit) {
      if (!hit.businesses.includes("polar")) await db().update(C).set({ businesses: [...hit.businesses, "polar"] }).where(eq(C.id, hit.id));
      return hit.id;
    }
  }
  const name = [cl.name, cl.surname].filter(Boolean).join(" ").trim();
  const phone = normalizePhone(cl.phone);
  if (!phone && !cl.email && !name) return null;
  const c = await findOrCreateContact("polar", "altegio", { name: name || undefined, phone, email: cl.email || undefined });
  if (cl.id && !c.altegioClientId) await db().update(C).set({ altegioClientId: String(cl.id) }).where(eq(C.id, c.id));
  return c.id;
}

export async function upsertClient(c: RunCtx, cl: AClient): Promise<void> {
  const contactId = await contactForClient(cl);
  if (!contactId) return;
  const C = schema.contacts;
  const day = altegioDay(cl.birth_date, tz());
  if (day) await db().update(C).set({ birthday: day }).where(and(eq(C.id, contactId), isNull(C.birthday)));
  const card = {
    contactId, altegioClientId: String(cl.id), gender: genderOf(cl), categories: (cl.categories ?? []).map((x) => x.title ?? "").filter(Boolean).slice(0, 30),
    discountPercent: num(cl.discount).toFixed(2), altegioComment: (cl.comment ?? "").slice(0, 4000), balance: num(cl.balance).toFixed(2),
    soldAmount: num(cl.sold_amount ?? cl.spent ?? cl.paid).toFixed(2), visitsCount: Math.round(num(cl.visits_count ?? cl.visits)),
    firstVisitAt: altegioDate(cl.first_visit_date, tz()), lastVisitAt: altegioDate(cl.last_visit_date, tz()),
    raw: cl as unknown as Record<string, unknown>, syncedAt: new Date(),
  };
  const [before] = await db().select({ id: schema.polarClientCards.id }).from(schema.polarClientCards).where(eq(schema.polarClientCards.altegioClientId, card.altegioClientId));
  await db().insert(schema.polarClientCards).values(card).onConflictDoUpdate({ target: schema.polarClientCards.altegioClientId, set: card });
  if (!before) bump(c, "clients");
}

async function stepClients(c: RunCtx, cur: AltegioImportCursor): Promise<StepResult> {
  const query: Record<string, string | number> = { page: cur.page, count: PAGE_CLIENTS };
  if (c.run.kind === "nightly") query.changed_after = `${c.run.sinceDay}T00:00:00`;
  const r = await altegioCall<AClient[]>(c.creds, "GET", `/clients/${loc(c.creds)}`, { query });
  const rows = r.data ?? [];
  for (const cl of rows) if (cl?.id) await upsertClient(c, cl);
  const total = Number((r.meta as { total_count?: number } | undefined)?.total_count ?? NaN);
  const done = rows.length < PAGE_CLIENTS || (Number.isFinite(total) && cur.page * PAGE_CLIENTS >= total) || cur.page >= 2000;
  return done ? { done: true } : { done: false, next: { step: "clients", page: cur.page + 1 } };
}

/** First / last visit and the paid sum come from the search endpoint (the list does not have them). Full run only. */
async function stepClientStats(c: RunCtx, cur: AltegioImportCursor): Promise<StepResult> {
  if (c.run.kind !== "full") return { done: true };
  const r = await soft(c, "client_stats", () => altegioCall<AClient[]>(c.creds, "POST", `/locations/${loc(c.creds)}/clients/search`, {
    body: { page: cur.page, page_size: PAGE, fields: ["id", "first_visit_date", "last_visit_date", "sold_amount", "visits_count"], order_by: "id", order_by_direction: "ASC" },
  }));
  const rows = r?.data ?? [];
  const K = schema.polarClientCards;
  for (const x of rows) {
    if (!x?.id) continue;
    const patch: Partial<typeof K.$inferInsert> = {};
    if (x.first_visit_date !== undefined) patch.firstVisitAt = altegioDate(x.first_visit_date, tz());
    if (x.last_visit_date !== undefined) patch.lastVisitAt = altegioDate(x.last_visit_date, tz());
    if (x.sold_amount !== undefined) patch.soldAmount = num(x.sold_amount).toFixed(2);
    if (x.visits_count !== undefined) patch.visitsCount = Math.round(num(x.visits_count));
    if (Object.keys(patch).length) await db().update(K).set(patch).where(eq(K.altegioClientId, String(x.id)));
  }
  return !r || rows.length < PAGE || cur.page >= 500 ? { done: true } : { done: false, next: { step: "client_stats", page: cur.page + 1 } };
}

// ------------------------------------------------------------------ 3. records

async function stepRecords(c: RunCtx, cur: AltegioImportCursor): Promise<StepResult> {
  // nightly: the 30-minute sync and the weekly reconcile own the records
  if (c.run.kind !== "full") return { done: true };
  const r = await altegioCall<AltegioRecord[]>(c.creds, "GET", `/records/${loc(c.creds)}`, {
    query: { start_date: c.run.sinceDay, end_date: c.run.untilDay, page: cur.page, count: PAGE, include_finance_transactions: 0, with_deleted: 1 },
  });
  const rows = r.data ?? [];
  for (const rec of rows) {
    if (!rec?.id || !rec.datetime) continue;
    if (await upsertAltegioRecord(rec, { historic: true, resourceKeys: c.resourceKeys, skipStats: true })) bump(c, "records");
    const [b] = await db().select({ contactId: schema.bookings.contactId }).from(schema.bookings).where(eq(schema.bookings.id, String(rec.id)));
    if (b?.contactId) c.touched.add(b.contactId);
  }
  if (c.touched.size > 200) await flushTouched(c);
  return rows.length < PAGE || cur.page >= 1000 ? { done: true } : { done: false, next: { step: "records", page: cur.page + 1 } };
}

// ------------------------------------------------------------------ 4. memberships and gift cards (per client)

const PASS_STATUS: Record<string, string> = { active: "active", activated: "active", not_activated: "active", frozen: "active", expired: "expired", finished: "used", used: "used", spent: "used", cancelled: "cancelled", canceled: "cancelled", deleted: "cancelled", blocked: "cancelled" };

export async function upsertPass(c: Pick<RunCtx, "counts">, contactId: string, a: AAbonement, history: { date: string; slug: string; title: string }[] | null) {
  const P = schema.passes;
  const left = a.is_united_balance ? num(a.united_balance_services_count) : linksCount(a.balance_container);
  const [type] = a.type?.id ? await db().select().from(schema.polarDirectory).where(and(eq(schema.polarDirectory.kind, "membership_type"), eq(schema.polarDirectory.altegioId, String(a.type.id)))) : [];
  const total = num((type?.data as { sessions?: number } | undefined)?.sessions) || num(a.type?.united_balance_services_count) || linksCount(a.type?.balance_container) || null;
  const validUntil = altegioDay(a.expiration_date, tz());
  const slug = (a.status?.slug ?? "").toLowerCase();
  const status = PASS_STATUS[slug] ?? (validUntil && validUntil < dayOf(new Date()) ? "expired" : left === 0 && total ? "used" : "active");
  const row = {
    contactId, title: (a.type?.title ?? "").slice(0, 200) || t("altegio.pass.title"), sessionsTotal: total, validUntil, price: num(a.type?.cost).toFixed(2), status,
    altegioAbonementId: String(a.id), altegioTypeId: a.type?.id ? String(a.type.id) : null, goodsTransactionId: a.goods_transaction_id ? String(a.goods_transaction_id) : null,
    number: a.number ?? null, sessionsLeft: Math.round(left), frozen: Boolean(a.is_frozen) || slug === "frozen", raw: a as unknown as Record<string, unknown>, syncedAt: new Date(),
    ...(history ? { history } : {}),
  };
  const [before] = await db().select({ id: P.id }).from(P).where(eq(P.altegioAbonementId, row.altegioAbonementId));
  await db().insert(P).values({ ...row, createdAt: altegioDate(a.created_date, tz()) ?? new Date() }).onConflictDoUpdate({ target: P.altegioAbonementId, targetWhere: sql`${P.altegioAbonementId} is not null`, set: row });
  if (!before) c.counts.passes = (c.counts.passes ?? 0) + 1;
}

const CERT_STATUS: Record<string, string> = { active: "active", activated: "active", not_activated: "active", used: "used", spent: "used", finished: "used", expired: "expired", cancelled: "cancelled", canceled: "cancelled", deleted: "cancelled" };

export async function upsertCertificate(c: Pick<RunCtx, "counts">, contactId: string | null, x: ACertificate) {
  const K = schema.certificates;
  const validUntil = altegioDay(x.expiration_date, tz());
  const balance = num(x.balance);
  const slug = (x.status?.slug ?? "").toLowerCase();
  const row = {
    business: "polar" as const, contactId, altegioCertificateId: String(x.id), number: (x.number ?? "").slice(0, 60), title: (x.type?.title ?? "").slice(0, 200),
    nominal: num(x.default_balance ?? x.type?.balance).toFixed(2), balance: balance.toFixed(2), validUntil,
    status: CERT_STATUS[slug] ?? (validUntil && validUntil < dayOf(new Date()) ? "expired" : balance <= 0 ? "used" : "active"),
    goodsTransactionId: x.goods_transaction_id ? String(x.goods_transaction_id) : null, issuedAt: altegioDate(x.created_date, tz()),
    raw: x as unknown as Record<string, unknown>, syncedAt: new Date(),
  };
  const [before] = await db().select({ id: K.id }).from(K).where(eq(K.altegioCertificateId, row.altegioCertificateId));
  await db().insert(K).values(row).onConflictDoUpdate({ target: K.altegioCertificateId, set: row });
  if (!before) c.counts.certificates = (c.counts.certificates ?? 0) + 1;
}

/** Clients whose loyalty is read: full — everyone who paid or holds a balance; nightly — clients with money in the last days or changed cards. */
async function loyaltyClients(c: RunCtx, after: string | undefined): Promise<{ altegioClientId: string; contactId: string }[]> {
  const K = schema.polarClientCards;
  const order = [asc(sql`length(${K.altegioClientId})`), asc(K.altegioClientId)];
  const afterCond = after ? sql`(length(${K.altegioClientId}), ${K.altegioClientId}) > (${after.length}, ${after})` : undefined;
  if (c.run.kind === "full") {
    return db().select({ altegioClientId: K.altegioClientId, contactId: K.contactId }).from(K)
      .where(and(afterCond, or(gt(K.soldAmount, "0"), sql`${K.balance} <> 0`, gt(K.visitsCount, 0)))).orderBy(...order).limit(LOYALTY_BATCH);
  }
  const since = new Date(`${c.run.sinceDay}T00:00:00Z`);
  return db().select({ altegioClientId: K.altegioClientId, contactId: K.contactId }).from(K)
    .where(and(afterCond, or(gt(K.syncedAt, c.run.startedAt ?? since), sql`exists (select 1 from payments p where p.contact_id = ${K.contactId} and p.source = 'altegio' and p.paid_at >= ${since.toISOString()}::timestamptz)`)))
    .orderBy(...order).limit(LOYALTY_BATCH);
}

async function stepLoyalty(c: RunCtx, cur: AltegioImportCursor): Promise<StepResult> {
  const list = await loyaltyClients(c, cur.after);
  for (const k of list) {
    const r = await soft(c, "loyalty", () => altegioCall<{ abonements?: AAbonement[]; certificates?: ACertificate[] }>(c.creds, "GET", `/locations/${loc(c.creds)}/client/${encodeURIComponent(k.altegioClientId)}/loyalty`));
    for (const a of r?.data?.abonements ?? []) {
      if (!a?.id) continue;
      let history: { date: string; slug: string; title: string }[] | null = null;
      if (c.run.kind === "full") {
        const h = await soft(c, "loyalty_history", () => altegioCall<{ date?: string; operation_type?: { slug?: string; title?: string } }[]>(c.creds, "GET",
          `/locations/${loc(c.creds)}/client/${encodeURIComponent(k.altegioClientId)}/loyalty/memberships/${a.id}/history`));
        if (h?.data) history = h.data.map((x) => ({ date: x.date ?? "", slug: x.operation_type?.slug ?? "", title: (x.operation_type?.title ?? "").slice(0, 120) })).slice(0, 500);
      }
      await upsertPass(c, k.contactId, a, history);
    }
    for (const x of r?.data?.certificates ?? []) if (x?.id) await upsertCertificate(c, k.contactId, x);
  }
  if (list.length < LOYALTY_BATCH) return { done: true };
  return { done: false, next: { step: "loyalty", page: cur.page + 1, after: list[list.length - 1].altegioClientId } };
}

// ------------------------------------------------------------------ 5. money

let walkIn: string | null = null;
/** The one contact for money without a client (a sale at the desk): tag `altegio_walk_in`. */
async function walkInContact(): Promise<string> {
  if (walkIn) {
    const [x] = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, walkIn));
    if (x) return walkIn;
  }
  const C = schema.contacts;
  const [hit] = await db().select({ id: C.id }).from(C).where(sql`${C.tags} ? 'altegio_walk_in'`).limit(1);
  if (hit) return (walkIn = hit.id);
  const [row] = await db().insert(C).values({ name: t("altegio.walkIn"), businesses: ["polar"], tags: ["altegio_walk_in"], source: "altegio" }).returning({ id: C.id });
  return (walkIn = row.id);
}

/** A finance transaction without the client's phone (the phone lives only in the CRM contact). */
const txRaw = (x: ATransaction): Record<string, unknown> => {
  const cl = obj(x.client);
  const { client: _c, comment: _comment, ...rest } = x;
  return { ...rest, client: cl.id ? { id: cl.id } : null };
};

export type TxOutcome = "payment" | "expense" | "skipped";

/**
 * One finance transaction → a payment (money in, a refund) or an expense (money out). Idempotent by `altegio:tx:<id>`.
 * Money in that the staff ALREADY entered in the panel for the same visit (same amount) is not added twice.
 */
export async function upsertTransaction(c: Pick<RunCtx, "counts" | "touched">, x: ATransaction): Promise<TxOutcome> {
  const amount = num(x.amount);
  if (!x.id || amount === 0 || x.deleted) return "skipped";
  const at = altegioDate(x.date, tz()) ?? new Date();
  const clientKey = `altegio:tx:${x.id}`;
  const cl = obj(x.client), supplier = obj(x.supplier), master = obj(x.master);
  const [acc] = x.account?.id ? await db().select().from(schema.polarDirectory).where(and(eq(schema.polarDirectory.kind, "account"), eq(schema.polarDirectory.altegioId, String(x.account.id)))) : [];
  const method = acc ? ((acc.data as { cash?: boolean }).cash ? "cash" : "card") : "other";
  const bookingId = x.record_id ? String(x.record_id) : null;
  const [booking] = bookingId ? await db().select({ id: schema.bookings.id, contactId: schema.bookings.contactId }).from(schema.bookings).where(eq(schema.bookings.id, bookingId)) : [];
  const isRefund = amount < 0 && Boolean(cl.id) && !supplier.id && !master.id && Boolean(x.record_id || x.visit_id || x.sold_item_id);
  if (amount > 0 || isRefund) {
    let contactId = cl.id ? await contactForClient(cl) : null;
    contactId ??= booking?.contactId ?? null;
    contactId ??= await walkInContact();
    const P = schema.payments;
    const [existing] = await db().select({ id: P.id }).from(P).where(eq(P.clientKey, clientKey));
    if (!existing && booking && amount > 0) {
      const [manual] = await db().select({ id: P.id }).from(P).where(and(eq(P.bookingId, booking.id), eq(P.source, "panel"), sql`${P.voidedAt} is null`, sql`${P.amount} = ${amount.toFixed(2)}`)).limit(1);
      if (manual) return "skipped";
    }
    let passId: string | null = null, line: { kind: string; title: string; qty: number; amount: number } | null = null;
    if (x.sold_item_type === "goods_transaction" && x.sold_item_id) {
      const [pass] = await db().select({ id: schema.passes.id, title: schema.passes.title }).from(schema.passes).where(eq(schema.passes.goodsTransactionId, String(x.sold_item_id)));
      if (pass) { passId = pass.id; line = { kind: "pass", title: pass.title, qty: 1, amount }; }
      else {
        const [cert] = await db().select({ title: schema.certificates.title, number: schema.certificates.number }).from(schema.certificates).where(eq(schema.certificates.goodsTransactionId, String(x.sold_item_id)));
        if (cert) line = { kind: "certificate", title: cert.title || cert.number, qty: 1, amount };
      }
    }
    const kind = amount < 0 ? "refund" : x.sold_item_type === "deposit_topup" ? "prepay" : "payment";
    const row = {
      business: "polar" as const, contactId, bookingId: booking ? booking.id : null, passId, amount: amount.toFixed(2), method, kind, paidAt: at,
      note: (x.expense?.title ?? "").slice(0, 200), clientKey, source: "altegio", altegioDocumentId: x.document_id ? String(x.document_id) : null,
      altegioAccountId: x.account?.id ? String(x.account.id) : null, raw: txRaw(x), ...(line ? { lines: [line] } : {}),
    };
    await db().insert(P).values(row).onConflictDoUpdate({ target: P.clientKey, set: row });
    if (!existing) { c.counts.payments = (c.counts.payments ?? 0) + 1; c.counts.paymentsCents = (c.counts.paymentsCents ?? 0) + toCents(amount); }
    c.touched.add(contactId);
    return "payment";
  }
  const E = schema.expenses;
  const cents = toCents(Math.abs(amount));
  const [existing] = await db().select({ id: E.id }).from(E).where(eq(E.clientKey, clientKey));
  const row = {
    business: "polar" as const, status: "confirmed" as const, spentOn: dayOf(at), amountCents: cents, supplier: (supplier.title || master.title || x.expense?.title || "").slice(0, 200),
    category: "other", method: method === "other" ? "transfer" : method, note: (x.expense?.title ?? "").slice(0, 200), source: "altegio", clientKey,
    confirmedAt: at, raw: txRaw(x),
  };
  await db().insert(E).values(row).onConflictDoUpdate({ target: E.clientKey, targetWhere: sql`${E.clientKey} is not null`, set: row });
  if (!existing) { c.counts.expenses = (c.counts.expenses ?? 0) + 1; c.counts.expensesCents = (c.counts.expensesCents ?? 0) + cents; }
  return "expense";
}

async function stepTransactions(c: RunCtx, cur: AltegioImportCursor): Promise<StepResult> {
  const r = await altegioCall<ATransaction[]>(c.creds, "GET", `/transactions/${loc(c.creds)}`, {
    query: { start_date: c.run.sinceDay, end_date: dayOf(new Date()), page: cur.page, count: PAGE, real_money: 1 },
  });
  const rows = r.data ?? [];
  for (const x of rows) await upsertTransaction(c, x);
  if (c.touched.size > 200) await flushTouched(c);
  return rows.length < PAGE || cur.page >= 1000 ? { done: true } : { done: false, next: { step: "transactions", page: cur.page + 1 } };
}

/** Product lines of sale documents → `payments.lines` of the payments of the same document (the money itself came with the transactions). */
async function stepGoods(c: RunCtx, cur: AltegioImportCursor): Promise<StepResult> {
  const r = await soft(c, "goods", () => altegioCall<AGoodsTx[]>(c.creds, "GET", `/storages/transactions/${loc(c.creds)}`, {
    query: { start_date: c.run.sinceDay, end_date: dayOf(new Date()), page: cur.page, count: PAGE },
  }));
  const rows = r?.data ?? [];
  const byDoc = new Map<string, { kind: string; title: string; qty: number; amount: number }[]>();
  for (const g of rows) {
    // a sale: stock goes down and a client or a master is on the line (receipts and write-offs have neither)
    if (!g.document_id || num(g.amount) >= 0 || (!obj(g.client).id && !obj(g.master).id)) continue;
    const list = byDoc.get(String(g.document_id)) ?? [];
    list.push({ kind: "good", title: (g.good?.title ?? "").slice(0, 200), qty: Math.abs(num(g.amount)), amount: num(g.cost) });
    byDoc.set(String(g.document_id), list);
  }
  const P = schema.payments;
  for (const [doc, lines] of byDoc) {
    const pays = await db().select({ id: P.id, lines: P.lines }).from(P).where(and(eq(P.altegioDocumentId, doc), eq(P.source, "altegio")));
    for (const p of pays) {
      const keep = p.lines.filter((l) => l.kind !== "good");
      await db().update(P).set({ lines: [...keep, ...lines] }).where(eq(P.id, p.id));
    }
  }
  return !r || rows.length < PAGE || cur.page >= 1000 ? { done: true } : { done: false, next: { step: "goods", page: cur.page + 1 } };
}

// ------------------------------------------------------------------ overview for the card

export type ImportOverview = {
  last: (Pick<AltegioImportRun, "id" | "kind" | "status" | "counts" | "createdAt" | "finishedAt" | "heartbeatAt"> & { step: AltegioImportStep; errors: { at: string; step: string; text: string }[] }) | null;
  lastNightly: Pick<AltegioImportRun, "status" | "finishedAt"> | null;
  totals: { clients: number; records: number; passes: number; certificates: number; payments: number; paymentsCents: number; expenses: number; expensesCents: number };
};

/** What is in the panel from Altegio (counted in the tables, not from the run) + the last runs with errors in words. */
export async function importOverview(): Promise<ImportOverview> {
  const [last] = await db().select().from(R()).where(eq(R().kind, "full")).orderBy(sql`${R().createdAt} desc`).limit(1);
  const [nightly] = await db().select({ status: R().status, finishedAt: R().finishedAt }).from(R()).where(eq(R().kind, "nightly")).orderBy(sql`${R().createdAt} desc`).limit(1);
  const n = sql<number>`count(*)::int`;
  const [[cl], [bk], [ps], [ce], [pay], [ex]] = await Promise.all([
    db().select({ n }).from(schema.polarClientCards),
    db().select({ n }).from(schema.bookings).where(eq(schema.bookings.origin, "altegio")),
    db().select({ n }).from(schema.passes).where(sql`${schema.passes.altegioAbonementId} is not null`),
    db().select({ n }).from(schema.certificates).where(sql`${schema.certificates.altegioCertificateId} is not null`),
    db().select({ n, s: sql<string>`coalesce(sum(${schema.payments.amount}), 0)::text` }).from(schema.payments).where(and(eq(schema.payments.source, "altegio"), sql`${schema.payments.voidedAt} is null`)),
    db().select({ n, s: sql<number>`coalesce(sum(${schema.expenses.amountCents}), 0)::int` }).from(schema.expenses).where(eq(schema.expenses.source, "altegio")),
  ]);
  return {
    last: last ? {
      id: last.id, kind: last.kind, status: last.status, counts: last.counts, createdAt: last.createdAt, finishedAt: last.finishedAt, heartbeatAt: last.heartbeatAt, step: last.cursor.step,
      errors: last.errors.slice(-5).map((e) => ({ at: e.at, step: e.step, text: errorWords(e) })),
    } : null,
    lastNightly: nightly ?? null,
    totals: { clients: cl.n, records: bk.n, passes: ps.n, certificates: ce.n, payments: pay.n, paymentsCents: toCents(pay.s), expenses: ex.n, expensesCents: ex.s },
  };
}

/** An error of a run in the owner's words. */
export const errorWords = (e: Pick<AltegioImportError, "code" | "step">): string => errorLine(e);
