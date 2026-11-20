#!/usr/bin/env node
/**
 * Проверка словарей i18n и список LV на вычитку (03-spec §9, П10).
 *   node scripts/i18n-check.mjs                  — проверить словари, вывести сводку
 *   node scripts/i18n-check.mjs --write-review   — обновить `src/messages/lv-review.json`
 */
import fs from "node:fs";
import path from "node:path";
import { ROOT, loadMessages, lvReviewList, usedKeys, placeholders, icuProblems, CY, DYNAMIC_PREFIXES } from "./i18n-lib.mjs";

const REVIEW = path.join(ROOT, "src/messages/lv-review.json");
const prev = fs.existsSync(REVIEW) ? JSON.parse(fs.readFileSync(REVIEW, "utf8")) : { draft: {} };
const sources = typeof prev.draft === "object" && !Array.isArray(prev.draft) ? prev.draft : {};
const review = lvReviewList(ROOT, sources);

if (process.argv.includes("--write-review")) {
  fs.writeFileSync(REVIEW, JSON.stringify(review, null, 2) + "\n");
  console.log(`lv-review.json: ${review.counts.lvDraft} черновиков, ${review.counts.lvMissing} без перевода`);
} else {
  const { ru, lv, dup } = loadMessages();
  const used = usedKeys();
  const problems = [];
  for (const d of dup) problems.push(`ключ в двух файлах: ${d}`);
  for (const [k, v] of Object.entries(ru)) { const p = icuProblems(v); if (p) problems.push(`${k}: ${p}`); if (!used.has(k) && !used.candidates.has(k) && !DYNAMIC_PREFIXES.some((x) => k.startsWith(x))) problems.push(`${k}: нигде не используется`); }
  for (const k of used.keys()) if (!(k in ru)) problems.push(`${k}: есть в коде, нет в ru`);
  for (const [k, v] of Object.entries(lv)) { if (!(k in ru)) problems.push(`${k}: есть в lv, нет в ru`); else if (placeholders(v).join() !== placeholders(ru[k]).join()) problems.push(`${k}: параметры lv и ru разные`); if (CY.test(v)) problems.push(`${k}: кириллица в lv`); }
  console.log(`ключей ru: ${Object.keys(ru).length}, lv: ${Object.keys(lv).length}, на вычитку: ${review.counts.lvMissing + review.counts.lvDraft}`);
  for (const p of problems) console.log("  " + p);
  process.exit(problems.length ? 1 : 0);
}
