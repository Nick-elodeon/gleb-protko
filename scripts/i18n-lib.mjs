/**
 * Общие функции проверок i18n (03-spec §9, П10): словари, ключи в коде, список LV на вычитку, счёт кириллицы в коде.
 * Используют тесты (`tests/i18n-*.test.ts`, `tests/cyrillic-ratchet.test.ts`) и командная строка (`scripts/i18n-check.mjs`, `scripts/cyrillic-baseline.mjs`).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SECTIONS = ["common", "nav", "shell", "today", "decisions", "autopilot", "bot", "clients", "orders", "tasks", "bookings", "team", "media", "numbers", "altegio", "content", "mail", "montage", "estimates", "series", "suppliers", "migration"];
export const CY = /[А-Яа-яЁё]/;

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

/** `{ ru: {ключ: текст}, lv: {...}, dup: [ключи, встретившиеся в двух файлах] }` */
export function loadMessages(root = ROOT) {
  const out = { ru: {}, lv: {}, dup: [], files: [] };
  for (const lang of ["ru", "lv"]) {
    for (const s of SECTIONS) {
      const p = path.join(root, "src/messages", lang, `${s}.json`);
      if (!fs.existsSync(p)) continue;
      out.files.push(path.relative(root, p));
      for (const [k, v] of Object.entries(readJson(p))) { if (k in out[lang]) out.dup.push(`${lang}:${k}`); out[lang][k] = v; }
    }
  }
  return out;
}

/** Имена `{param}` в строке, включая вложенные в plural. Для сравнения RU и LV. */
export function placeholders(msg) {
  const names = new Set();
  // Ветка склонения `one{слово}` — не параметр: категории (zero, one, two, few, many, other, =N) пропускаем.
  const re = /(?<!\\)(?<!(?:\b(?:zero|one|two|few|many|other)|=\d+))\{\s*([A-Za-z_]\w*)\s*(?:,|\})/g;
  let m;
  while ((m = re.exec(msg))) names.add(m[1]);
  return [...names].sort();
}

/** Есть ли у строки с plural обязательная ветка other и уравновешены ли скобки. */
export function icuProblems(msg) {
  let depth = 0;
  for (let i = 0; i < msg.length; i++) {
    if (msg[i] === "\\") { i++; continue; }
    if (msg[i] === "{") depth++;
    else if (msg[i] === "}") { depth--; if (depth < 0) return "лишняя }"; }
  }
  if (depth !== 0) return "скобки не закрыты";
  if (/,\s*plural\s*,/.test(msg) && !/other\s*\{/.test(msg)) return "в plural нет ветки other";
  return null;
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== ".next") yield* walk(p); }
    else if (/\.(ts|tsx)$/.test(e.name)) yield p;
  }
}

/** Ключи, которые код запрашивает литералом: `t("a.b")`, `tl("a.b")`, `tr(L, "a.b")` (бот: без префикса `bot.`). */
export function usedKeys(root = ROOT) {
  const used = new Map(); // ключ → файлы
  const candidates = new Map(); // литералы в файлах бота, похожие на ключи: считаются «используемыми», если такой ключ есть
  const add = (k, f) => { (used.get(k) ?? used.set(k, new Set()).get(k)).add(path.relative(root, f)); };
  const reT = /(?<![\w$.])(?:t|tl)\(\s*"([A-Za-z][\w]*(?:\.[\w]+)+)"/g;
  const reTr = /(?<![\w$.])tr\(\s*(?:[^,()]|\([^()]*\))+,\s*"([\w]+(?:\.[\w]+)*)"/g;
  const reLit = /"([a-z][\w]*(?:\.[\w]+)+)"/g;
  for (const f of walk(path.join(root, "src"))) {
    const src = fs.readFileSync(f, "utf8");
    let m;
    while ((m = reT.exec(src))) add(m[1], f);
    if (/tgpult|digest|bot\.ts|notify/.test(f)) {
      while ((m = reTr.exec(src))) add(`bot.${m[1]}`, f);
      // ключ мог попасть в вызов через условие: `tr(L, polar ? "card.polar.client" : "card.client")`
      while ((m = reLit.exec(src))) (candidates.get(`bot.${m[1]}`) ?? candidates.set(`bot.${m[1]}`, new Set()).get(`bot.${m[1]}`)).add(path.relative(root, f));
    }
  }
  used.candidates = candidates;
  return used;
}

/** Склонять ли ключ динамически (имя собирается в коде): такие ключи не считаются «неиспользуемыми». */
// content.wp4.threads.phase.: the key is returned by genPhase() (lib/content/wp4/threads-state.ts) and translated in the Threads view
// content.el. / decisions.postCard.fmt.: element names and format words picked from a table (editor/element-name.ts, approvals/post-label.ts)
export const DYNAMIC_PREFIXES = ["bot.src.", "media.", "numbers.label.", "content.cal.", "content.wp4.threads.phase.", "content.el.", "decisions.postCard.fmt.",
  // migration.*: page «Переезд из Битрикса» (steps, routes, checklist, counters, statuses and error codes are picked by id from a table)
  "migration.step.", "migration.route.", "migration.check.", "migration.moved.", "migration.needs.", "migration.run.", "migration.status.", "migration.err.code.", "migration.err.plan", "migration.plan."];

/** Список LV на вычитку: ключи без LV (экран показывает RU) и ключи с черновиком LV. */
export function lvReviewList(root = ROOT, sources = {}) {
  const { ru, lv } = loadMessages(root);
  const missing = Object.keys(ru).filter((k) => !(k in lv)).sort();
  const draft = Object.keys(lv).filter((k) => k in ru).sort();
  // §9: LV длиннее RU больше чем на 30 % — кнопка или заголовок может не поместиться; смотреть на экране 360 px
  const long = draft.filter((k) => lv[k].length > ru[k].length * 1.3 && lv[k].length - ru[k].length >= 3).map((k) => `${k}: ${ru[k].length} → ${lv[k].length}`);
  return {
    _: "Список для носителя LV. missing — перевода нет, в интерфейсе показан RU (фолбэк). draft — черновик из глоссария, §3.5 спецификации или прежних строк бота; читать до выпуска. long — LV длиннее RU больше чем на 30 %: проверить, что помещается. Генерирует scripts/i18n-check.mjs --write-review, сверяет tests/i18n-parity.test.ts.",
    counts: { ru: Object.keys(ru).length, lvDraft: draft.length, lvMissing: missing.length },
    draft: Object.fromEntries(draft.map((k) => [k, sources[k] ?? "draft"])),
    long,
    missing,
  };
}

/** Число литералов с кириллицей по файлам `src/` (комментарии не считаются; словари `src/messages` — не код). */
export function cyrillicCounts(root = ROOT) {
  const files = {};
  for (const f of walk(path.join(root, "src"))) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    if (rel.startsWith("src/messages/")) continue;
    const src = fs.readFileSync(f, "utf8");
    if (!CY.test(src)) continue;
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, false, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let n = 0;
    const v = (node) => {
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && CY.test(node.text)) n++;
      else if (ts.isJsxText(node) && CY.test(node.text)) n++;
      ts.forEachChild(node, v);
    };
    v(sf);
    if (n) files[rel] = n;
  }
  const total = Object.values(files).reduce((a, b) => a + b, 0);
  return { total, files };
}
