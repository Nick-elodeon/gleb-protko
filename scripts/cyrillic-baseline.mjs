#!/usr/bin/env node
/**
 * Ратчет кириллицы (03-spec §9): число строковых литералов и JSX-текстов с кириллицей в `src/` (кроме `src/messages/`) только убывает.
 *
 *   node scripts/cyrillic-baseline.mjs            — сравнить с `scripts/cyrillic-baseline.json` (код 1, если выросло или не зафиксировано улучшение)
 *   node scripts/cyrillic-baseline.mjs --write    — зафиксировать текущие числа (только если они не больше прежних; `--force` — иначе)
 *
 * Новый русский текст экрана пишется в `src/messages/ru/*.json` и берётся через `t("ключ")`. Кириллица в данных (причины отказа в базе, шаблоны клиентам,
 * промпты ИИ) остаётся в коде и входит в базу: файл в списке — значит, это сознательно.
 */
import fs from "node:fs";
import path from "node:path";
import { ROOT, cyrillicCounts } from "./i18n-lib.mjs";

const FILE = path.join(ROOT, "scripts/cyrillic-baseline.json");
export const readBaseline = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : { total: 0, files: {} });

/** Сравнение: `grew` — файлы, где стало больше (или новый файл), `shrunk` — где меньше (улучшение не зафиксировано). */
export function compare(cur, base) {
  const grew = [], shrunk = [];
  for (const [f, n] of Object.entries(cur.files)) { const b = base.files[f] ?? 0; if (n > b) grew.push({ file: f, now: n, was: b }); else if (n < b) shrunk.push({ file: f, now: n, was: b }); }
  for (const [f, b] of Object.entries(base.files)) if (!(f in cur.files)) shrunk.push({ file: f, now: 0, was: b });
  return { grew, shrunk };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cur = cyrillicCounts();
  const base = readBaseline();
  const { grew, shrunk } = compare(cur, base);
  if (process.argv.includes("--write")) {
    if (grew.length && !process.argv.includes("--force")) { console.error("Кириллицы стало больше, чем в базе:\n" + grew.map((g) => `  ${g.file}: ${g.was} → ${g.now}`).join("\n") + "\nВынесите строки в src/messages или добавьте --force."); process.exit(1); }
    const files = Object.fromEntries(Object.keys(cur.files).sort().map((k) => [k, cur.files[k]]));
    fs.writeFileSync(FILE, JSON.stringify({ _: "Ратчет кириллицы: литералы с кириллицей в src/ (кроме src/messages). Только вниз. Обновлять: node scripts/cyrillic-baseline.mjs --write", total: cur.total, files }, null, 2) + "\n");
    console.log(`записано: ${cur.total} литералов в ${Object.keys(files).length} файлах (было ${base.total})`);
  } else {
    console.log(`кириллица в коде: ${cur.total} (база ${base.total})`);
    for (const g of grew) console.log(`  ВЫРОСЛО ${g.file}: ${g.was} → ${g.now}`);
    for (const s of shrunk) console.log(`  уменьшилось ${s.file}: ${s.was} → ${s.now} (зафиксируйте: --write)`);
    process.exit(grew.length || shrunk.length ? 1 : 0);
  }
}
