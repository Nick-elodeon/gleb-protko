/**
 * Nightly check of the ANWIS price list PDF (part of `suppliers-nightly`). The PDF is public; the server asks it with HEAD
 * (ETag / Last-Modified / size) and downloads it only when those differ from what is known, then compares sha256 with the edition
 * extracted into the repo. A changed file is stored (storage `suppliers/anwis/<sha256>.pdf`), the prices are marked «possibly
 * outdated» and the owner is told ONCE per file. A newer edition published under the next file name (…PRICE_LIST3.pdf) is found by
 * one more HEAD and told once too. Re-extracting a new edition is a manual step (python on a dev machine, see
 * docs/suppliers/anwis-extract.md) — the server keeps pricing from the JSON in the repo meanwhile.
 *
 * State: the «anwis» row of supplier_accounts — `fields` (etag, lastModified, bytes, sha256, changedSha, changedAt, storedKey,
 * notifiedSha, nextUrl, notifiedNext), `lastCheckAt`, `lastOkAt`, `lastError`, status ok / error.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ownerIds, notifyNow } from "@/lib/engine/consumers";
import { putObject } from "@/lib/storage";
import { t } from "@/i18n";
import { agentFor, chainErrorOf, requestVia } from "../tls";
import { anwisList, type AnwisPriceList } from "./pricelist";

const A = () => schema.supplierAccounts;
export type AnwisState = {
  fields: Record<string, string>; status: "off" | "ok" | "error"; lastCheckAt: Date | null; lastOkAt: Date | null; lastError: string | null;
};

export async function anwisState(): Promise<AnwisState> {
  const [r] = await db().select().from(A()).where(eq(A().supplier, "anwis"));
  return { fields: { ...(r?.fields ?? {}) }, status: r?.status ?? "off", lastCheckAt: r?.lastCheckAt ?? null, lastOkAt: r?.lastOkAt ?? null, lastError: r?.lastError ?? null };
}

async function saveState(set: { fields: Record<string, string>; status: "ok" | "error"; lastError: string | null; now: Date; ok: boolean }) {
  const v = { fields: set.fields, status: set.status, lastError: set.lastError, lastCheckAt: set.now, ...(set.ok ? { lastOkAt: set.now } : {}), updatedAt: set.now };
  const [cur] = await db().select({ id: A().id }).from(A()).where(eq(A().supplier, "anwis"));
  if (cur) await db().update(A()).set(v).where(eq(A().id, cur.id));
  else await db().insert(A()).values({ supplier: "anwis", ...v });
}

/** Prices may be outdated: the PDF changed since the edition in the repo, or a newer edition was found. */
export const outdatedOf = (f: Record<string, string>, l: Pick<AnwisPriceList, "pdf"> = anwisList()) => Boolean((f.changedSha && f.changedSha !== l.pdf.sha256) || f.nextUrl);

export type Http = (url: string, method: "HEAD" | "GET") => Promise<Response>;

/** HEAD / GET of a public anwis.home.pl file; the bundled home.pl intermediate is used when the chain is incomplete. Fully verified TLS. */
export const anwisHttp: Http = async (url, method) => {
  const timeout = method === "GET" ? 120_000 : 15_000;
  try {
    return await fetch(url, { method, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    if (!chainErrorOf(e)) throw e;
    const agent = await agentFor(new URL(url).hostname);
    if (!agent) throw e;
    return requestVia(agent, url, { method }, timeout);
  }
};

/** «…PRICE_LIST2.pdf» → «…PRICE_LIST3.pdf» (the next edition's likely name); null when the name has no number. */
export function nextEditionUrl(url: string): string | null {
  const m = /^(.*?)(\d+)(\.pdf)$/i.exec(url);
  return m ? `${m[1]}${Number(m[2]) + 1}${m[3]}` : null;
}

export type AnwisCheck = { changed: boolean; same: boolean; downloaded: boolean; nextUrl: string | null; notified: boolean; error?: string };

export async function checkAnwisPriceList(now = new Date(), opts: { http?: Http; store?: (key: string, body: Buffer) => Promise<void>; list?: AnwisPriceList } = {}): Promise<AnwisCheck> {
  const http = opts.http ?? anwisHttp;
  const store = opts.store ?? ((key, body) => putObject(key, body, "application/pdf"));
  const l = opts.list ?? anwisList();
  const st = await anwisState();
  const f = { ...st.fields };
  const out: AnwisCheck = { changed: false, same: false, downloaded: false, nextUrl: null, notified: false };
  try {
    const head = await http(l.url, "HEAD");
    if (!head.ok) throw new Error(`HTTP ${head.status}`);
    const etag = head.headers.get("etag") ?? "", lm = head.headers.get("last-modified") ?? "", size = head.headers.get("content-length") ?? "";
    const known = f.sha256 ?? l.pdf.sha256;
    const sameHeaders = f.sha256 ? (etag ? etag === f.etag : true) && (lm ? lm === f.lastModified : true) && (size ? size === f.bytes : true) && Boolean(etag || lm || size)
      // first check: only the size is comparable with the repo's copy
      : Boolean(size) && size === String(l.pdf.bytes) && !f.etag;
    let sha = known;
    if (!sameHeaders) {
      const get = await http(l.url, "GET");
      if (!get.ok) throw new Error(`HTTP ${get.status}`);
      const body = Buffer.from(await get.arrayBuffer());
      out.downloaded = true;
      sha = createHash("sha256").update(body).digest("hex");
      if (sha !== l.pdf.sha256 && f.storedKey !== `suppliers/anwis/${sha}.pdf`) {
        await store(`suppliers/anwis/${sha}.pdf`, body);
        f.storedKey = `suppliers/anwis/${sha}.pdf`;
      }
      f.bytes = String(body.length);
    } else if (size) f.bytes = size;
    Object.assign(f, { etag, lastModified: lm, sha256: sha });
    if (sha !== l.pdf.sha256) {
      out.changed = true;
      if (f.changedSha !== sha) { f.changedSha = sha; f.changedAt = now.toISOString(); }
    } else { out.same = true; delete f.changedSha; delete f.changedAt; }
    // a newer edition under the next file name (cheap: one HEAD)
    const nu = nextEditionUrl(l.url);
    if (nu) {
      const n = await http(nu, "HEAD").catch(() => null);
      if (n && n.ok) { out.nextUrl = nu; f.nextUrl = nu; } else delete f.nextUrl;
    }
    // tell the owner once per changed file / per newer edition
    const tellFile = out.changed && f.notifiedSha !== sha;
    const tellNext = !!out.nextUrl && f.notifiedNext !== out.nextUrl;
    if (tellFile || tellNext) {
      const to = await ownerIds();
      const key = tellFile ? `anwis-pricelist:${sha.slice(0, 16)}` : `anwis-pricelist-next:${out.nextUrl}`;
      const body = [tellNext ? t("suppliers.anwis.alert.next", { url: out.nextUrl ?? "" }) : t("suppliers.anwis.alert.changed"), t("suppliers.anwis.alert.manual")].join("\n");
      if (to.length) out.notified = (await notifyNow({ to, kind: "ops_alert", entity: { type: "supplier_pricelist", id: "anwis" }, title: t("suppliers.anwis.alert.title"), body, actorId: "system", dedupeKey: key })).length > 0;
      if (tellFile) f.notifiedSha = sha;
      if (tellNext) f.notifiedNext = out.nextUrl!;
    }
    await saveState({ fields: f, status: "ok", lastError: null, now, ok: true });
  } catch (e) {
    out.error = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 240) : String(e).slice(0, 240);
    await saveState({ fields: f, status: "error", lastError: out.error, now, ok: false });
  }
  return out;
}
