/**
 * Nightly (03:20 Riga, `suppliers-nightly`): catalog sync of both suppliers, then the price watch — every reference point re-priced
 * live; a changed price is recorded (supplier_price_changes), the cache updated, and the owner gets ONE short summary per night
 * (notification → Telegram, like every other owner notification). A login failure sets «ошибка входа» and tells the owner once.
 * Last, the ANWIS price list PDF is checked (src/lib/suppliers/anwis/check.ts).
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { SUPPLIERS, type SupplierId } from "@/lib/db/schema/suppliers";
import { ownerIds, notifyNow } from "@/lib/engine/consumers";
import { fmtMoney } from "@/lib/money";
import { t } from "@/i18n";
import { accountRow, markNotified, markResult, SUPPLIER_NAMES } from "./accounts";
import { syncDextera, syncZaluzi, productRow, type SyncReport } from "./catalog";
import { configHash, livePrice, storeCache } from "./price";
import { SupplierError } from "./http";
import { checkAnwisPriceList, type AnwisCheck } from "./anwis/check";

export type WatchChange = { supplier: SupplierId; label: string; old: number | null; new: number | null };
/** A run whose price changes look like a bug (a share / a count of the supplier's points moved at once): nothing of it is written. */
export type SuspiciousRun = { supplier: SupplierId; changed: number; total: number };
export type NightlyReport = { syncs: SyncReport[]; checked: number; changes: WatchChange[]; failed: number; notified: boolean; loginFailed: SupplierId[]; suspicious: SuspiciousRun[]; anwis?: AnwisCheck };

/** Sanity guard: more than 20 % of a supplier's comparable points (once there are at least 5) or more than 50 points changed in ONE run. */
export const SUSPICIOUS = { share: 0.2, minPoints: 5, maxPoints: 50 };
export const isSuspicious = (changed: number, total: number) => changed > SUSPICIOUS.maxPoints || (total >= SUSPICIOUS.minPoints && changed / total > SUSPICIOUS.share);

/**
 * Re-price every reference point of the connected suppliers. Only a real price → real price difference is a change:
 *  · the first check of a point (lastCents null) silently stores the baseline;
 *  · no price / a refused size / a failed call is a failed check: lastCents and the cache are not touched;
 *  · when the changes of a supplier look wrong (isSuspicious) none of them is written (cache, lastCents, history) or told.
 */
export async function runPriceWatch(now = new Date()): Promise<{ checked: number; changes: WatchChange[]; failed: number; loginFailed: SupplierId[]; suspicious: SuspiciousRun[] }> {
  const W = schema.supplierPriceWatch;
  const out = { checked: 0, changes: [] as WatchChange[], failed: 0, loginFailed: [] as SupplierId[], suspicious: [] as SuspiciousRun[] };
  for (const s of SUPPLIERS) {
    const acc = await accountRow(s);
    if (!acc?.secretCipher) continue;
    type Pending = { w: typeof W.$inferSelect; live: { purchase: number; list: number | null; allowed: boolean } };
    const moved: Pending[] = [];
    let comparable = 0;
    for (const w of await db().select().from(W).where(eq(W.supplier, s))) {
      const r = await productRow(s, w.productKey);
      if (!r || r.removedAt) continue;
      try {
        const live = await livePrice(r, w.choices, w.wMm / 1000, w.hMm / 1000);
        if (live.purchase === null || !live.allowed) { out.failed++; continue; }
        out.checked++;
        const real = { purchase: live.purchase, list: live.list, allowed: live.allowed };
        if (w.lastCents === null) {
          await storeCache(s, w.productKey, configHash(w.choices), w.wMm, w.hMm, real.purchase, real.list, real.allowed, now);
          await db().update(W).set({ lastCents: real.purchase, lastAt: now }).where(eq(W.id, w.id));
          continue;
        }
        comparable++;
        if (real.purchase !== w.lastCents) { moved.push({ w, live: real }); continue; }
        await storeCache(s, w.productKey, configHash(w.choices), w.wMm, w.hMm, real.purchase, real.list, real.allowed, now);
        await db().update(W).set({ lastAt: now }).where(eq(W.id, w.id));
      } catch (e) {
        out.failed++;
        if (e instanceof SupplierError && (e.code === "auth" || e.code === "session")) { if (!out.loginFailed.includes(s)) out.loginFailed.push(s); break; }
      }
    }
    if (out.loginFailed.includes(s)) continue;
    if (isSuspicious(moved.length, comparable)) out.suspicious.push({ supplier: s, changed: moved.length, total: comparable });
    else {
      for (const { w, live } of moved) {
        await storeCache(s, w.productKey, configHash(w.choices), w.wMm, w.hMm, live.purchase, live.list, live.allowed, now);
        await db().insert(schema.supplierPriceChanges).values({ watchId: w.id, supplier: s, productKey: w.productKey, label: w.label, oldCents: w.lastCents, newCents: live.purchase, at: now });
        await db().update(W).set({ lastCents: live.purchase, lastAt: now }).where(eq(W.id, w.id));
        out.changes.push({ supplier: s, label: w.label, old: w.lastCents, new: live.purchase });
      }
    }
    if (out.checked) await markResult(s, null).catch(() => undefined);
  }
  return out;
}

const eur = (c: number | null) => (c === null ? "—" : fmtMoney(c, { decimals: "always" }));

/** The owner's summary text (short, one line per change, at most 12). */
export function summaryText(changes: WatchChange[]): { title: string; body: string } {
  const lines = changes.slice(0, 12).map((c) => `${SUPPLIER_NAMES[c.supplier]} · ${c.label}: ${eur(c.old)} → ${eur(c.new)}`);
  if (changes.length > 12) lines.push(t("suppliers.watch.more", { n: changes.length - 12 }));
  return { title: t("suppliers.watch.title", { n: changes.length }), body: `${lines.join("\n")}\n${t("suppliers.watch.note")}` };
}

async function tellLoginFailure(s: SupplierId, day: string) {
  const r = await accountRow(s);
  if (!r || r.errorNotifiedAt) return;
  const to = await ownerIds();
  if (to.length) await notifyNow({ to, kind: "ops_alert", entity: { type: "supplier_account", id: s }, title: t("suppliers.alert.loginTitle", { name: SUPPLIER_NAMES[s] }), body: t("suppliers.alert.loginBody"), actorId: "system", dedupeKey: `supplier-login:${s}:${day}` });
  await markNotified(s);
}

async function tellSuspicious(x: SuspiciousRun, day: string) {
  const to = await ownerIds();
  if (!to.length) return;
  await notifyNow({ to, kind: "ops_alert", entity: { type: "supplier_prices_suspicious", id: `${x.supplier}:${day}` }, title: t("suppliers.alert.suspiciousTitle", { name: SUPPLIER_NAMES[x.supplier], n: x.changed, m: x.total }), body: t("suppliers.alert.suspiciousBody"), actorId: "system", dedupeKey: `supplier-suspicious:${x.supplier}:${day}` });
}

export async function runNightly(now = new Date(), opts: { sync?: boolean; anwis?: boolean } = {}): Promise<NightlyReport> {
  const day = now.toISOString().slice(0, 10);
  const syncs: SyncReport[] = [];
  const loginFailed = new Set<SupplierId>();
  if (opts.sync !== false) {
    for (const [s, fn] of [["zaluzi", syncZaluzi], ["dextera", syncDextera]] as const) {
      const acc = await accountRow(s);
      if (!acc?.secretCipher) continue;
      const r = await fn().catch((e): SyncReport => ({ supplier: s, seen: 0, added: 0, removed: 0, errors: 1, complete: false, loginFailed: e instanceof SupplierError && e.code === "auth" }));
      syncs.push(r);
      if (r.loginFailed) loginFailed.add(s);
    }
  }
  const w = await runPriceWatch(now);
  for (const s of w.loginFailed) { loginFailed.add(s); await markResult(s, new SupplierError("auth", "login")).catch(() => undefined); }
  for (const s of loginFailed) await tellLoginFailure(s, day);
  for (const x of w.suspicious) await tellSuspicious(x, day);
  let notified = false;
  if (w.changes.length) {
    const to = await ownerIds();
    const { title, body } = summaryText(w.changes);
    if (to.length) notified = (await notifyNow({ to, kind: "digest", entity: { type: "supplier_prices", id: day }, title, body, actorId: "system", dedupeKey: `supplier-prices:${day}` })).length > 0;
    await db().update(schema.supplierPriceChanges).set({ notifiedAt: now }).where(and(isNull(schema.supplierPriceChanges.notifiedAt)));
  }
  // ANWIS: is the published price list still the edition in the repo? (one HEAD; the PDF only when it changed)
  const anwis = opts.anwis === false ? undefined : await checkAnwisPriceList(now).catch((e): AnwisCheck => ({ changed: false, same: false, downloaded: false, nextUrl: null, notified: false, error: String(e).slice(0, 200) }));
  return { syncs, checked: w.checked, changes: w.changes, failed: w.failed, notified, loginFailed: [...loginFailed], suspicious: w.suspicious, ...(anwis ? { anwis } : {}) };
}
