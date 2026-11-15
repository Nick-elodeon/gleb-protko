/**
 * Short-lived per-chat state of multi-step dialogs («К чему?», «Отпуск…»). Kept in the `settings` table under the key
 * `tg.pending:<chatId>` (no schema change, survives restarts, works with several processes). Claiming is atomic.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import type { FileDesc } from "./types";

export type VacationDraft = {
  from: string; to: string; delegateId: string | null; delegateName: string | null; limitCents: number | null; pauseOutbound: boolean;
};
export type Pending =
  | { kind: "files"; files: FileDesc[]; caption: string; groupId: string | null; awaitSearch: boolean; at: number }
  | { kind: "vacation"; draft: VacationDraft; editing: boolean; at: number };

const TTL_MS = 30 * 60_000;
/** Files sent within this window are one batch (an album, or several photos in a row); later ones start a new list. */
const BATCH_MS = 120_000;
const key = (chatId: string) => `tg.pending:${chatId}`;

export async function getPending(chatId: string, now = Date.now()): Promise<Pending | null> {
  const r = await db().execute(sql`select value from settings where key = ${key(chatId)} and coalesce(business, '') = '' limit 1`);
  const v = (r as unknown as { value: Pending }[])[0]?.value;
  if (!v || now - v.at > TTL_MS) return null;
  return v;
}

export async function setPending(chatId: string, p: Pending) {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${key(chatId)}, null, ${JSON.stringify(p)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}

/** Atomically take and delete the state (the second of two parallel taps gets null). */
export async function takePending(chatId: string, now = Date.now()): Promise<Pending | null> {
  const r = await db().execute(sql`delete from settings where key = ${key(chatId)} and coalesce(business, '') = '' returning value`);
  const v = (r as unknown as { value: Pending }[])[0]?.value;
  return v && now - v.at <= TTL_MS ? v : null;
}

export async function clearPending(chatId: string) {
  await db().execute(sql`delete from settings where key = ${key(chatId)} and coalesce(business, '') = ''`);
}

/**
 * Add files to the pending list (albums arrive as parallel updates: the append is one SQL statement).
 * Returns `prompt = true` for exactly one of the updates of a media group (or always for a single file).
 */
export async function appendFiles(chatId: string, files: FileDesc[], caption: string, groupId: string | null): Promise<{ prompt: boolean }> {
  const fresh: Pending = { kind: "files", files, caption, groupId: null, awaitSearch: false, at: Date.now() };
  const k = key(chatId);
  const staleBefore = Date.now() - BATCH_MS;
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${k}, null, ${JSON.stringify(fresh)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set
      value = case
        when settings.value->>'kind' = 'files' and (settings.value->>'at')::bigint > ${staleBefore}
          then jsonb_set(jsonb_set(settings.value, '{files}', (settings.value->'files') || ${JSON.stringify(files)}::jsonb),
                         '{caption}', to_jsonb(coalesce(nullif(${caption}, ''), settings.value->>'caption', '')))
        else excluded.value end,
      updated_at = now()`);
  if (!groupId) return { prompt: true };
  // The first update of an album claims the prompt.
  const claimed = await db().execute(sql`
    update settings set value = jsonb_set(value, '{groupId}', to_jsonb(${groupId}::text))
    where key = ${k} and coalesce(business, '') = '' and (value->>'groupId') is distinct from ${groupId} returning 1`);
  return { prompt: (claimed as unknown as unknown[]).length > 0 };
}
