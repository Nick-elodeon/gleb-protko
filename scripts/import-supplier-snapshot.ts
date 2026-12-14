/**
 * Snapshot prices of the blind suppliers (ZALUZI.LV, Dextera) from a crawl file → supplier_products (fallback prices, «по снимку от
 * <дата>») + reference points of the nightly price watch. Live prices always win; the snapshot is used only when the supplier does
 * not answer. Запуск: `npx tsx --tsconfig tsconfig.worker.json scripts/import-supplier-snapshot.ts <file.json>`.
 */
import { readFileSync } from "node:fs";
import { importSnapshot } from "../src/lib/suppliers/import";
import { closeDb } from "../src/lib/db";

const file = process.argv[2];
if (!file) { console.error("usage: import-supplier-snapshot.ts <file.json>"); process.exit(2); }
importSnapshot(JSON.parse(readFileSync(file, "utf8")))
  .then(async (r) => { console.log(JSON.stringify(r, null, 2)); await closeDb(); process.exit(0); })
  .catch(async (e) => { console.error(e); await closeDb().catch(() => undefined); process.exit(1); });
