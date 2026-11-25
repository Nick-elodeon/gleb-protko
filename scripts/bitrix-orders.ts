/** Заказы из выигранных сделок Bitrix. Запуск: `npx tsx --tsconfig tsconfig.worker.json scripts/bitrix-orders.ts [--apply]` (без --apply — только подсчёт). */
import { createOrdersFromBitrixDeals } from "../src/lib/import/bitrix/orders";

const apply = process.argv.includes("--apply");
createOrdersFromBitrixDeals({ dryRun: !apply }).then((r) => { console.log(JSON.stringify({ apply, ...r, revenueEur: r.revenueCents / 100 })); process.exit(0); })
  .catch((e) => { console.error(e); process.exit(1); });
