/**
 * M0-1 (MARKETING-PLAN A.0-2): read-only review of OLD raw uploads that are still public (`img|vid|aud/…` served by
 * /api/files without login). Nothing is changed or deleted: the list is for the owner's decision.
 *   npx tsx --tsconfig tsconfig.worker.json scripts/pool-public-audit.ts          summary + used/unused split
 *   npx tsx --tsconfig tsconfig.worker.json scripts/pool-public-audit.ts --list   also every asset id (no keys printed)
 */
import { sql } from "drizzle-orm";
import { db, closeDb } from "../src/lib/db";

type Row = { id: string; kind: string; source: string; created_at: string; used: boolean };

async function main() {
  const rows = (await db().execute(sql`
    select a.id, a.kind, a.source, a.created_at::text as created_at,
      exists (select 1 from posts p where p.source_asset_ids @> to_jsonb(array[a.id::text])) as used
    from assets a
    where a.visibility = 'public' and a.deleted_at is null and a.source in ('web', 'telegram')
      and a.storage_key ~ '^(img|vid|aud)/'
    order by a.created_at`)) as unknown as Row[];
  const by = (f: (r: Row) => string) => rows.reduce<Record<string, number>>((m, r) => ((m[f(r)] = (m[f(r)] ?? 0) + 1), m), {});
  console.log(`Публичные исходники (до пула): ${rows.length}`);
  console.log("по типу:", by((r) => r.kind), "по источнику:", by((r) => r.source));
  console.log(`использованы в постах: ${rows.filter((r) => r.used).length}, не использованы: ${rows.filter((r) => !r.used).length}`);
  if (process.argv.includes("--list")) for (const r of rows) console.log(`${r.id}\t${r.kind}\t${r.source}\t${r.created_at}\t${r.used ? "used" : "unused"}`);
  console.log("Ничего не изменено. Решение (оставить / сделать приватными / удалить неиспользованные) — за владельцем.");
}

main().then(() => closeDb()).catch(async (e) => { console.error(e); await closeDb(); process.exit(1); });
