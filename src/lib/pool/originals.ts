/**
 * Lost pool originals (owner 12.12): five videos lost their stored files on 09.12 (the old dropWorkingCopy bug, fixed since), yet stayed
 * in «Из Материалов» as normal — the owner picked them and the whole montage died with a raw «ffprobe exited 1: … No such file». Now:
 *  - `checkOriginals` — is the stored file there? A missing one is first RECOVERED (the Telegram `file_id` the bot received it with: the
 *    own Bot API server / the cloud API downloads it again; the bytes must match the stored SHA-256), else MARKED (`assets.original_missing_at`)
 *    so lists show «Файл потерян — пришлите заново» without probing the storage on every render; a file that is back clears the mark;
 *  - `restoreFromDuplicate` (ingest.ts): the same file sent to the bot again is a «duplicate» of the lost material — its bytes go back
 *    into that material's storage key instead of being thrown away;
 *  - `checkPoolOriginalsOnce` (worker start) / `scripts/pool-originals.ts`: every pool video / voice checked once, the lost ones marked.
 * Never deletes anything.
 */
import { and, desc, eq, inArray, isNotNull, isNull, like, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { objectExists, putObjectFile, verifyObject } from "../storage";

export type OriginalAsset = { id: string; storageKey: string; mime: string; sha256: string | null; originalMissingAt?: Date | null };
export type OriginalState = "ok" | "recovered" | "lost" | "unknown";
export type RecoverResult = { ok: true; via: string } | { ok: false; reason: string };

type FetchFile = (fileId: string) => Promise<{ path: string; sha256: string; size: number; cleanup: () => Promise<void>; release: () => Promise<boolean> }>;
export type OriginalsDeps = { fetchFile?: FetchFile; log?: (line: string) => void;
  /** background callers only (the once-per-install check at worker start): waits while a person's build / captions job runs, before each
   *  Telegram re-download (12.12: a 1.1 GB original fetched and hashed right after a deploy took the 2 cores from a waiting build) */
  yieldTo?: () => Promise<void> };

const A = () => schema.assets;

async function setMissing(assetId: string, missing: boolean): Promise<void> {
  await db().update(A()).set({ originalMissingAt: missing ? new Date() : null })
    .where(and(eq(A().id, assetId), missing ? isNull(A().originalMissingAt) : isNotNull(A().originalMissingAt)));
}

const inflight = new Map<string, Promise<RecoverResult>>();

/**
 * The original again from Telegram: every source row of the asset's material that still has a `file_id` (newest first). The bytes must
 * be the stored ones (SHA-256, when known); the object is written to the SAME key and verified, then the mark is cleared. One recovery
 * per asset at a time (a second caller waits for the first).
 */
export function recoverOriginal(a: OriginalAsset, deps: OriginalsDeps = {}): Promise<RecoverResult> {
  const running = inflight.get(a.id);
  if (running) return running;
  const p = (async (): Promise<RecoverResult> => {
    const log = deps.log ?? (() => undefined);
    const S = schema.materialSourceFiles, M = schema.materialItems;
    const rows = await db().select({ fileId: S.fileId, name: S.name }).from(S).innerJoin(M, eq(M.id, S.materialId))
      .where(and(eq(M.assetId, a.id), isNotNull(S.fileId), inArray(S.state, ["live", "duplicate"]))).orderBy(desc(S.createdAt));
    if (!rows.length) return { ok: false, reason: "no Telegram file_id (uploaded from a device or a working file)" };
    const fetchFile: FetchFile = deps.fetchFile ?? (async (id) => (await import("../telegram")).fetchTelegramFile(id));
    let last = "";
    for (const r of rows) {
      let f: Awaited<ReturnType<FetchFile>> | null = null;
      try {
        f = await fetchFile(r.fileId!);
        if (a.sha256 && f.sha256 !== a.sha256) { last = "the bytes Telegram gave differ from the stored file (SHA-256)"; continue; }
        await putObjectFile(a.storageKey, f.path, a.mime, { sha256: f.sha256 });
        if (!(await verifyObject(a.storageKey, { bytes: f.size, sha256: f.sha256 }))) { last = "the written file did not verify"; continue; }
        await setMissing(a.id, false);
        await f.release().catch(() => false);
        log(`original ${a.id}: recovered from Telegram (${r.name ?? "file"})`);
        return { ok: true, via: "telegram" };
      } catch (e) {
        last = String((e as Error)?.message ?? e).slice(0, 200);
      } finally {
        await f?.cleanup().catch(() => undefined);
      }
    }
    log(`original ${a.id}: not recovered — ${last}`);
    return { ok: false, reason: last || "not recovered" };
  })().finally(() => inflight.delete(a.id));
  inflight.set(a.id, p);
  return p;
}

/**
 * The state of each original: there → «ok» (an old mark cleared); missing → recovered (`recover`, default on) or marked «lost»; the
 * storage could not be asked → «unknown» (nothing marked; the caller goes on as before).
 */
export async function checkOriginals(assets: readonly OriginalAsset[], o: { recover?: boolean } & OriginalsDeps = {}): Promise<Map<string, OriginalState>> {
  const out = new Map<string, OriginalState>();
  for (const a of assets) {
    if (out.has(a.id)) continue;
    const there = await objectExists(a.storageKey);
    if (there === true) { if (a.originalMissingAt) await setMissing(a.id, false); out.set(a.id, "ok"); continue; }
    if (there === null) { out.set(a.id, "unknown"); continue; }
    if (o.recover !== false) {
      await o.yieldTo?.().catch(() => undefined);
      const r = await recoverOriginal(a, o);
      if (r.ok) { out.set(a.id, "recovered"); continue; }
    }
    await setMissing(a.id, true);
    (o.log ?? (() => undefined))(`original ${a.id}: lost (${a.storageKey})`);
    out.set(a.id, "lost");
  }
  return out;
}

/**
 * The same file sent again (a duplicate by `file_unique_id` / SHA-256) of a material whose original is lost: its bytes go back to that
 * material's key (verified), the mark is cleared. Only for files stored byte for byte (video, voice); `false` = nothing to restore.
 */
export async function restoreFromDuplicate(materialId: string, file: { path: string; sha256: string; size: number }): Promise<boolean> {
  const [r] = await db().select({ a: A() }).from(schema.materialItems).innerJoin(A(), eq(A().id, schema.materialItems.assetId))
    .where(eq(schema.materialItems.id, materialId)).limit(1);
  const a = r?.a;
  if (!a || a.deletedAt || (a.kind !== "video" && a.kind !== "audio")) return false;
  if (a.sha256 && a.sha256 !== file.sha256) return false;
  if (!a.originalMissingAt && (await objectExists(a.storageKey)) !== false) return false;
  await putObjectFile(a.storageKey, file.path, a.mime, { sha256: file.sha256 });
  if (!(await verifyObject(a.storageKey, { bytes: file.size, sha256: file.sha256 }))) return false;
  await setMissing(a.id, false);
  return true;
}

/** Every pool video / voice (not deleted) checked: the lost ones recovered or marked. Returns the counts and the lost assets. */
export async function checkPoolOriginals(o: { recover?: boolean; ids?: readonly string[] } & OriginalsDeps = {}): Promise<{ checked: number; ok: number; recovered: number; lost: Array<{ id: string; name: string | null; key: string }>; unknown: number }> {
  const conds = [isNull(A().deletedAt), like(A().storageKey, "pool/%"), inArray(A().kind, ["video", "audio"])];
  // asset or material ids, or their prefixes (the owner's report names the pool ids «5efd100d…», as /api/pool/<id> takes them)
  const prefix = (id: string) => `${id.replace(/[%_\\]/gu, "")}%`;
  if (o.ids?.length) conds.push(or(...o.ids.map((id) => sql`(${A().id}::text like ${prefix(id)} or ${A().id} in (select asset_id from material_items where id::text like ${prefix(id)}))`))!);
  const rows = await db().select({ id: A().id, storageKey: A().storageKey, mime: A().mime, sha256: A().sha256, originalMissingAt: A().originalMissingAt, name: A().originalName })
    .from(A()).where(and(...conds));
  const st = await checkOriginals(rows, o);
  const res = { checked: rows.length, ok: 0, recovered: 0, lost: [] as Array<{ id: string; name: string | null; key: string }>, unknown: 0 };
  for (const r of rows) {
    const s = st.get(r.id);
    if (s === "ok") res.ok++; else if (s === "recovered") res.recovered++; else if (s === "unknown") res.unknown++;
    else res.lost.push({ id: r.id, name: r.name, key: r.storageKey });
  }
  return res;
}

const ONCE_KEY = "pool.check_originals_2026_12_12";
/** Once per install (worker start): the originals lost before this fix are found, recovered where Telegram still has them, else marked. */
export async function checkPoolOriginalsOnce(log: (line: string) => void = (l) => console.log(`[pool-originals] ${l}`)): Promise<number> {
  const t = schema.settings;
  const done = await db().insert(t).values({ key: ONCE_KEY, business: null, value: { at: new Date().toISOString() } }).onConflictDoNothing().returning({ id: t.id });
  if (!done.length) return 0;
  const r = await checkPoolOriginals({ log, yieldTo: async () => { await yieldToInteractive({ log }); } });
  log(`checked ${r.checked}: ok ${r.ok}, recovered ${r.recovered}, lost ${r.lost.length}${r.lost.length ? ` (${r.lost.map((x) => x.name ?? x.id).join(", ")})` : ""}, unknown ${r.unknown}`);
  return r.lost.length;
}

/**
 * Background work waits here while a person waits for the server (a montage build / captions job holds the whisper PRIORITY key, any
 * process), polling every `pollMs`, at most `maxMs` in a row (never starved for ever). `busy` is injectable for the tests.
 */
export async function yieldToInteractive(o: { busy?: () => Promise<boolean>; pollMs?: number; maxMs?: number; log?: (line: string) => void } = {}): Promise<number> {
  const busy = o.busy ?? (async () => (await import("@/lib/video-editor/proxy-prewarm")).interactiveBusy());
  const t0 = Date.now(), max = o.maxMs ?? 10 * 60_000;
  let said = false;
  while (Date.now() - t0 < max && (await busy().catch(() => false))) {
    if (!said) { said = true; o.log?.("a person's build is running — background recovery waits"); }
    await new Promise((ok) => setTimeout(ok, o.pollMs ?? 3000));
  }
  return Date.now() - t0;
}

/** Does this material's stored file need its bytes again (marked lost, or not in the storage)? The intake then downloads a duplicate. */
export async function needsRestore(materialId: string): Promise<boolean> {
  const [r] = await db().select({ a: A() }).from(schema.materialItems).innerJoin(A(), eq(A().id, schema.materialItems.assetId))
    .where(eq(schema.materialItems.id, materialId)).limit(1);
  const a = r?.a;
  if (!a || a.deletedAt || (a.kind !== "video" && a.kind !== "audio")) return false;
  return !!a.originalMissingAt || (await objectExists(a.storageKey)) === false;
}

/**
 * A quick answer before a build starts (no download): «ok» (there, or the storage could not be asked), «recoverable» (missing, but the bot
 * still has its Telegram file — the build will fetch it), «lost» (missing, nothing to fetch: marked now).
 */
export async function originalProblem(a: OriginalAsset): Promise<"ok" | "recoverable" | "lost"> {
  const there = await objectExists(a.storageKey);
  if (there !== false) { if (there && a.originalMissingAt) await setMissing(a.id, false); return "ok"; }
  const S = schema.materialSourceFiles, M = schema.materialItems;
  const [src] = await db().select({ id: S.id }).from(S).innerJoin(M, eq(M.id, S.materialId))
    .where(and(eq(M.assetId, a.id), isNotNull(S.fileId), inArray(S.state, ["live", "duplicate"]))).limit(1);
  if (src) return "recoverable";
  await setMissing(a.id, true);
  return "lost";
}
