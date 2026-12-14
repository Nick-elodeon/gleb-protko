#!/usr/bin/env node
/**
 * Линт текстов интерфейса (03-spec §11.4, П10).
 *
 *   node scripts/lint-copy.mjs [--base main] [--all-errors] [--verbose] [--json] [файлы...]
 *
 * Файлы, изменённые относительно `main` (`git diff --name-only main` + неотслеживаемые), проверяются СТРОГО: нарушение = ошибка (код 1).
 * Остальные файлы `src/` — режим предупреждения (код 0). `--all-errors` делает ошибкой всё.
 * Исключения: комментарий `lint-copy-allow` на строке или строкой выше; блок `lint-copy-off` … `lint-copy-on`;
 * `lint-copy-disable-file` в первых 5 строках. Раздел «Для настройщика» оформляйте блоком off/on.
 * Правила — только по тексту (регулярные выражения, без AST): быстро и без зависимостей, возможны редкие ложные срабатывания.
 */
import { execSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const LIMITS = { button: 24, menu: 16, heading: 40, line: 90, tip: 240, toastWords: 6 };

/** Запрещённый у владельца жаргон (§3.5). `re` — на строке текста. */
export const FORBIDDEN = [
  ["ИИ-помощник", /ИИ-помощник/i, "«ИИ»"],
  ["Продвижение", /(?<![а-яёa-z])Продвижени[еяюй]/, "«Реклама»"],
  ["Проверки", /(?<![а-яёa-z])Проверки(?![а-яё])/, "название раздела «Проверки» убрано"],
  ["Лаборатория", /Лаборатори[яиюей]/i, "«Что попробовать»"],
  ["гипотеза", /гипотез[а-яё]*/i, "«предположение»"],
  ["Для специалиста", /Для специалиста/, "убрать у владельца"],
  ["лид", /(?<![а-яёa-z])лид(?:а|у|ы|ов|ом|е|ам|ами|ах)?(?![а-яёa-z])/i, "«заявка»"],
  ["апрув", /апрув[а-яё]*/i, "«решение», «Да»"],
  ["утвердить зелёные", /утвердить зел[её]ные/i, "«Одобрить всё без риска»"],
  ["Джарвис", /Джарвис[а-яё]*/i, "«ИИ»"],
  ["хук", /(?<![а-яёa-z])хук(?:а|у|и|ов|ом|е)?(?![а-яёa-z])/i, "«первая фраза»"],
  ["синк", /(?<![а-яёa-z])синк(?:а|у|и|ов|ом|е)?(?![а-яёa-z])/i, "«обновление данных»"],
  ["токен", /токен[а-яё]*/i, "«ключ доступа»"],
  ["CTR", /(?<![A-Za-z_])CTR(?![A-Za-z_])/, "«Кликабельность»"],
  ["CPL", /(?<![A-Za-z_])CPL(?![A-Za-z_])/, "«Цена заявки»"],
  ["CPC", /(?<![A-Za-z_])CPC(?![A-Za-z_])/, "«Цена клика»"],
  ["ROAS", /(?<![A-Za-z_])ROAS(?![A-Za-z_])/, "«Выручка на 1 € рекламы»"],
  ["LTV", /(?<![A-Za-z_])LTV(?![A-Za-z_])/, "«Сумма за всё время»"],
  ["Cash/Accrual", /Cash\s*\/\s*Accrual/i, "«Как считаем»"],
  ["Оба", /(?<![А-Яа-яЁё])Оба(?![А-Яа-яЁё])/, "«Все»"],
  ["Нужно ваше действие", /Нужно ваше действие/i, "«Нужен ваш шаг»"],
  ["Нужно ваше решение", /Нужно ваше решение/i, "«Ждёт вас»"],
];

/**
 * Redesign 13.12 (glossary of «Контент»): ONE verb for approval — «Одобрить / Ждёт одобрения / Одобрен».
 * «Утвердить», «утверждён», «согласование», «На согласование» must not come back in the RU texts of content and decisions.
 * «утверждение» in the sense «a claim» (ie risks) is not matched. Always an error, in old files too (`approval-word`).
 */
export const RETIRED_APPROVAL = [
  ["Утвердить", /[Уу]тверди|[Уу]твержд(?:ён|ен(?![иь]))|[Уу]твержда(?:ет|ют|ющ)/, "«Одобрить», «Одобрен»"],
  ["согласование", /[Сс]огласова/, "«Ждёт одобрения», «Отправить на одобрение»"],
  // round 2 (glossary of «Контент»): the old words of the section must not come back either
  ["Создать план идей", /Создать план идей/, "«Предложить идеи на неделю»"],
  ["Сделать материал", /Сделать материал/, "«Сделать пост»"],
  ["Фото-пост", /Фото-пост/, "«Фото»"],
  ["На проверке", /На проверке/, "«Ждёт одобрения»"],
  ["Сухой прогон", /[Сс]ухой прогон/, "«Пробный просмотр»"],
  ["Лидер плана", /Лидер плана/, "«Лучшая идея недели»"],
  ["запасной путь", /запасной путь/, "«Загрузить с компьютера»"],
  ["Лента 4:5", /Лента 4:5/, "«Для ленты, 4:5»"],
  // round 3 (14.12): the words removed this round must not come back either
  ["Ждёт решения", /Ждёт решения/, "«Ждёт одобрения»"],
  ["Готово к публикации", /Готово к публикации/, "«Запланировано»"],
  ["картинки остаются", /картинки (?:остаются|не меняются|не изменятся|не менялись)|и картинки (?:остаются|не)/, "«фото на слайдах не меняются»"],
  ["собирать карусель", /собирать карусель/, "«делать карусель»"],
  ["Скачать ZIP", /Скачать ZIP/, "«Скачать слайды»"],
  ["через API", /через API/, "«автоматически»"],
  ["Зацепка", /Зацепка/, "«Первый слайд»"],
  ["Открыть «Решения»", /Открыть «Решения»/, "«Открыть всё, что ждёт вас»"],
  ["Решения: ждут вас", /Решения: ждут вас/, "«Ждут вас: N»"],
  ["Опубликовать «…» в Instagram", /Опубликовать «[^»]*» в Instagram/, "«Одобрить «…»»"],
  // round 4 (14.12): removed after the live check of round 3 (7/10)
  ["Ждут меня", /Ждут меня/, "«Ждут вас»"],
  ["Правило предложило", /Правило предложило/, "«Предложено автоматически»"],
  ["Одобрить безопасные", /[Оо]добрить безопасные|Безопасные \(/, "«Одобрить всё без риска»"],
  ["Выполнить шаг", /Выполнить шаг/, "«Открыть и сделать»"],
  ["Собрать слайды карусели вручную", /Собрать слайды карусели/, "«Сделать слайды карусели без ИИ»"],
  ["Понял так", /Понял так:$|слайдов — как обычно/, "«Что получится:», «число слайдов — подберём сами»"],
  ["Открыть студию", /Открыть студию/, "«Открыть все настройки», «Дальше»"],
  ["без автотекста", /без автотекста/, "«карусель, где весь текст пишете сами»"],
  ["Для тех, кто", /Для тех, кто/, "«Для кого: новые / сравнивают / готовы купить»"],
  ["запланировать N публикаций", /запланировать[^"]*публикаци/, "«Одобрить и запланировать 7 постов»"],
  ["Постов: N в календаре", /(?:Календарь загружен|Показано: \{states\})\. Постов/, "«Идей и постов: N»"],
  ["11 коротких постов", /\d+ коротких постов на неделю/, "«По ритму недели — N постов, сейчас готово M»"],
];
/**
 * Round 6 (14.12): the cards of «Ждут вас» and the «Пороги одобрения» form in plain words — no «2FA», no «КП», no «отчёт №1».
 * Watched in the RU decisions texts and the decisions / approvals code (`decisions-plain`), always an error.
 */
export const DECISIONS_PLAIN = [
  ["2FA", /(?<![A-Za-z0-9])2FA(?![A-Za-z0-9])/, "«код подтверждения из приложения»"],
  ["КП", /(?<![А-Яа-яЁёA-Za-z])КП(?![А-Яа-яЁё])/, "«коммерческое предложение»"],
  ["отчёт №", /[Оо]тч[её]т №/, "«Отчёт»"],
];
export const DECISIONS_PLAIN_JSON = /^src\/messages\/ru\/decisions\.json$/;
export const DECISIONS_PLAIN_CODE = /^src\/(components\/approvals|app\/\(app\)\/decisions|lib\/decisions|lib\/approvals)\//;
export function decisionsPlainHit(text) {
  for (const [name, re, hint] of DECISIONS_PLAIN) if (re.test(text)) return `«${name}» в текстах решений → ${hint}`;
  return null;
}

/** Message files and code folders the approval-word rule watches. */
export const RETIRED_APPROVAL_JSON = /^src\/messages\/ru\/(content|decisions|series|today|nav)\.json$/;
export const RETIRED_APPROVAL_CODE = /^src\/(app\/\(app\)\/content|components\/content|lib\/content|components\/approvals|app\/\(app\)\/decisions)\//;
export function retiredApprovalHit(text) {
  for (const [name, re, hint] of RETIRED_APPROVAL) if (re.test(text)) return `«${name}» убрано из текстов контента → ${hint}`;
  return null;
}
/** The rule on a flat RU message file: every value; the line is the key's line. */
export function lintRetiredApprovalJson(file, source) {
  const out = [];
  const lines = source.split("\n");
  lines.forEach((l, i) => {
    const m = l.match(/^\s*"([^"]+)":\s*"((?:[^"\\]|\\.)*)"/);
    if (!m) return;
    const hit = retiredApprovalHit(m[2]);
    if (hit) out.push({ file, line: i + 1, rule: "approval-word", msg: `${m[1]}: ${hit}` });
    const plain = DECISIONS_PLAIN_JSON.test(file) ? decisionsPlainHit(m[2]) : null;
    if (plain) out.push({ file, line: i + 1, rule: "approval-word", msg: `${m[1]}: ${plain}` });
  });
  return out;
}

const ENV_RE = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{5,}(?![A-Za-z0-9_])/;
const ENV_NEEDS_UNDERSCORE_OR_LEN = (m) => m.includes("_") || m.length >= 8;
const HAS_LETTER = /[A-Za-zА-Яа-яЁё]/;
const TEXT_ATTRS = "title|placeholder|label|aria-label|alt|text|more|hint|description|caption|subtitle|empty|cta";

const isOwnerScope = (f) =>
  /^src\/(app\/\(app\)|components)\//.test(f) && !/^src\/components\/ui\//.test(f) && !f.includes("/dev/") ||
  /(^|\/)(describe|render)\.ts$/.test(f) && /approvals|tgpult/.test(f);

const lineOf = (src, idx) => src.slice(0, idx).split("\n").length;

function maskComments(src) {
  // длина и переводы строк сохраняются, чтобы номера строк совпадали
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p) => p + " ".repeat(m.length - p.length));
}

/** Проверка одного файла. Возвращает [{file,line,rule,msg}]. */
export function lintSource(file, source) {
  const out = [];
  const lines = source.split("\n");
  if (lines.slice(0, 5).some((l) => l.includes("lint-copy-disable-file"))) return out;
  const off = new Array(lines.length + 2).fill(false);
  let on = false;
  lines.forEach((l, i) => {
    if (l.includes("lint-copy-off")) on = true;
    off[i + 1] = on;
    if (l.includes("lint-copy-on")) on = false;
  });
  const allowed = (line) => off[line] || (lines[line - 1] ?? "").includes("lint-copy-allow") || (lines[line - 2] ?? "").includes("lint-copy-allow");
  const add = (idx, rule, msg, base = 0) => {
    const line = lineOf(source, idx + base);
    if (!allowed(line)) out.push({ file, line, rule, msg });
  };
  const code = maskComments(source);
  const owner = isOwnerScope(file);
  const jsx = /\.tsx$/.test(file);

  // 1. className: uppercase, text-[Npx]
  if (jsx) {
    for (const m of code.matchAll(/(?:className|class)\s*=\s*(?:\{[^}]*\}|"[^"]*"|'[^']*'|`[^`]*`)|clsx\([^)]*\)|cn\([^)]*\)/g)) {
      if (/(^|[\s"'`])uppercase(?=[\s"'`}])/.test(m[0])) add(m.index, "uppercase", "uppercase на тексте запрещён (читается хуже, ломает LV)");
      const px = m[0].match(/text-\[\d+(?:\.\d+)?px\]/);
      if (px) add(m.index, "text-px", `${px[0]}: используйте шкалу text-micro/small/body/…`);
    }
  }

  // 2. тексты JSX: узлы, кнопки, заголовки
  const nodes = []; // {text, idx, tag, attrs}
  if (jsx) {
    for (const m of code.matchAll(/<([A-Za-z][\w.]*)((?:[^<>]|=>)*?)>([^<>{}]+)<\/\1>/g)) {
      const text = m[3].replace(/\s+/g, " ").trim();
      if (!text || !HAS_LETTER.test(text)) continue;
      nodes.push({ text, idx: m.index + m[0].indexOf(">") + 1, tag: m[1], attrs: m[2] });
    }
    // голые узлы между разметкой: >текст<
    for (const m of code.matchAll(/>([^<>{}=;]{2,})</g)) {
      const text = m[1].replace(/\s+/g, " ").trim();
      if (!text || !HAS_LETTER.test(text) || /^[\w$.\[\]()'"`,:?&|!<>=+\-*/]+$/.test(text) && !/[А-Яа-яЁё]/.test(text) && !/\s/.test(text)) continue;
      if (nodes.some((n) => n.idx === m.index + 1)) continue;
      nodes.push({ text, idx: m.index + 1, tag: "", attrs: "" });
    }
    for (const n of nodes) {
      const isBtn = /^(Button|button|LinkButton|SubmitButton|IconButton)$/.test(n.tag) || /className=["'{`][^>]*\bbtn\b/.test(n.attrs);
      if (isBtn && n.text.length > LIMITS.button) add(n.idx, "button-len", `кнопка ${n.text.length} зн. > ${LIMITS.button}: «${n.text}»`);
      if (/^(h1|h2|h3|PageTitle|Title)$/.test(n.tag) && n.text.length > LIMITS.heading) add(n.idx, "heading-len", `заголовок ${n.text.length} зн. > ${LIMITS.heading}: «${n.text}»`);
      if (!isBtn && !/^h[1-6]$/.test(n.tag) && n.text.length > LIMITS.line) add(n.idx, "line-len", `строка ${n.text.length} зн. > ${LIMITS.line}: «${n.text.slice(0, 50)}…» (вынесите в «?» или «Подробнее»)`);
    }
    // атрибуты-тексты и подсказки
    for (const m of code.matchAll(new RegExp(`(?<![\\w-])(${TEXT_ATTRS})\\s*=\\s*(?:"([^"]*)"|\\{\\s*"([^"]*)"\\s*\\}|\\{\\s*\`([^\`$]*)\`\\s*\\})`, "g"))) {
      const text = m[2] ?? m[3] ?? m[4] ?? "";
      if (!text || !HAS_LETTER.test(text)) continue;
      const tipAttr = /^(text|more)$/.test(m[1]) && /<InfoTip\b[^>]*$/.test(code.slice(Math.max(0, m.index - 400), m.index));
      if (tipAttr && m[1] === "text" && text.length > LIMITS.tip) add(m.index, "tip-len", `«?» ${text.length} зн. > ${LIMITS.tip}: «${text.slice(0, 40)}…»`);
      if (!tipAttr && text.length > LIMITS.line && /\s/.test(text)) add(m.index, "line-len", `текст в атрибуте ${m[1]} ${text.length} зн. > ${LIMITS.line}`);
      envCheck(m.index, text);
      if (owner) forbidCheck(m.index, text);
    }
    for (const n of nodes) {
      envCheck(n.idx, n.text);
      if (owner) forbidCheck(n.idx, n.text);
    }
  }

  // 3. тосты ≤6 слов
  for (const m of code.matchAll(/toast\.\w+\(\s*(?:"([^"]+)"|'([^']+)'|`([^`$]+)`)/g)) {
    const t = m[1] ?? m[2] ?? m[3];
    const words = t.trim().split(/\s+/).length;
    if (words > LIMITS.toastWords) add(m.index, "toast-len", `тост ${words} слов > ${LIMITS.toastWords}: «${t}»`);
  }

  // 4. меню ≤16
  if (/(^|\/)nav-config\.ts$/.test(file)) {
    for (const m of code.matchAll(/label:\s*"([^"]+)"/g)) if (m[1].length > LIMITS.menu) add(m.index, "menu-len", `пункт меню ${m[1].length} зн. > ${LIMITS.menu}: «${m[1]}»`);
  }

  // 5. жаргон в строковых литералах владельческих файлов (не только JSX)
  if (owner || /(describe|render)\.ts$/.test(file)) {
    for (const m of code.matchAll(/"((?:[^"\\\n]|\\.){4,})"|'((?:[^'\\\n]|\\.){4,})'|`([^`$\n]{4,})`/g)) {
      const t = m[1] ?? m[2] ?? m[3];
      if (!/[А-Яа-яЁё]/.test(t) && !/\s/.test(t)) continue; // идентификаторы и ключи
      if (/^[\w./:#?&=%@-]+$/.test(t)) continue;
      if (jsx && nodes.length === 0) forbidCheck(m.index, t);
      else if (!jsx) forbidCheck(m.index, t);
      else if (!nodes.some((n) => n.text === t.trim())) forbidCheck(m.index, t);
    }
  }

  // 6. retired approval words in string literals of the content / decisions code (redesign 13.12)
  if (RETIRED_APPROVAL_CODE.test(file)) {
    for (const m of code.matchAll(/"((?:[^"\\\n]|\\.){2,})"|'((?:[^'\\\n]|\\.){2,})'|`([^`\n]{2,})`|>([^<>{}]{2,})</g)) {
      const t = m[1] ?? m[2] ?? m[3] ?? m[4];
      const hit = /[А-Яа-яЁё]/.test(t) ? retiredApprovalHit(t) : null;
      if (hit) add(m.index, "approval-word", hit);
    }
  }
  // 7. round 6: plain words in the decisions / approvals code («2FA», «КП», «отчёт №»)
  if (DECISIONS_PLAIN_CODE.test(file)) {
    for (const m of code.matchAll(/"((?:[^"\\\n]|\\.){2,})"|'((?:[^'\\\n]|\\.){2,})'|`([^`\n]{2,})`|>([^<>{}]{2,})</g)) {
      const t = m[1] ?? m[2] ?? m[3] ?? m[4];
      const hit = /[А-Яа-яЁё]/.test(t) ? decisionsPlainHit(t) : null;
      if (hit) add(m.index, "approval-word", hit);
    }
  }

  function envCheck(idx, text) {
    const m = text.match(ENV_RE);
    if (m && ENV_NEEDS_UNDERSCORE_OR_LEN(m[0]) && owner) add(idx, "env-name", `имя переменной окружения «${m[0]}» на экране (вынесите в «Для настройщика»)`);
  }
  function forbidCheck(idx, text) {
    const seen = new Set();
    for (const [name, re, hint] of FORBIDDEN) {
      if (re.test(text) && !seen.has(name)) { seen.add(name); add(idx, "jargon", `«${name}» запрещено у владельца → ${hint}`); }
    }
  }
  // убрать дубли (одна строка + правило + сообщение)
  const uniq = new Map();
  for (const v of out) uniq.set(`${v.line}|${v.rule}|${v.msg}`, v);
  return [...uniq.values()].sort((a, b) => a.line - b.line);
}

function walk(dir, acc = []) {
  for (const f of readdirSync(dir)) {
    if (f === "node_modules" || f.startsWith(".")) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(f) && !/\.(test|d)\.tsx?$/.test(f)) acc.push(p);
  }
  return acc;
}

const SKIP = [/^src\/lib\/copy\/terms\.ts$/, /^src\/messages\//, /^src\/lib\/numbers\/labels\.ts$/, /^src\/lib\/db\//, /^src\/app\/dev\//];

export function changedFiles(base = "main", cwd = process.cwd()) {
  const run = (c) => { try { return execSync(c, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean); } catch { return []; } };
  return new Set([...run(`git diff --name-only ${base}`), ...run("git ls-files -o --exclude-standard")]);
}

function main() {
  const args = process.argv.slice(2);
  const flag = (k) => args.includes(k);
  const bi = args.indexOf("--base");
  const base = bi >= 0 ? args[bi + 1] : "main";
  const explicit = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--base");
  const root = process.cwd();
  const all = explicit.length ? explicit.map((f) => relative(root, join(root, f)).split(sep).join("/")) : walk(join(root, "src")).map((p) => relative(root, p).split(sep).join("/"));
  const strict = changedFiles(base, root);
  let errors = 0, warns = 0;
  const report = [];
  for (const f of all) {
    if (SKIP.some((r) => r.test(f))) continue;
    let src;
    try { src = readFileSync(join(root, f), "utf8"); } catch { continue; }
    const isStrict = flag("--all-errors") || strict.has(f);
    for (const v of lintSource(f, src)) {
      report.push({ ...v, level: isStrict ? "error" : "warn" });
      if (isStrict) errors++; else warns++;
    }
  }
  // the approval-word rule: always an error, in every RU message file of content / decisions and in old code files too
  for (const r of report) if (r.rule === "approval-word" && r.level !== "error") { r.level = "error"; errors++; warns--; }
  const msgDir = join(root, "src/messages/ru");
  for (const f of readdirSync(msgDir).map((n) => `src/messages/ru/${n}`).filter((f) => RETIRED_APPROVAL_JSON.test(f))) {
    if (explicit.length && !all.includes(f)) continue;
    for (const v of lintRetiredApprovalJson(f, readFileSync(join(root, f), "utf8"))) { report.push({ ...v, level: "error" }); errors++; }
  }
  if (flag("--json")) console.log(JSON.stringify(report, null, 1));
  else {
    const show = flag("--verbose") ? report : report.filter((r) => r.level === "error");
    for (const r of show) console.log(`${r.level === "error" ? "ERROR" : "warn "} ${r.file}:${r.line} [${r.rule}] ${r.msg}`);
    console.log(`lint-copy: ${errors} ошибок (изменённые файлы), ${warns} предупреждений (старые файлы${flag("--verbose") ? "" : ", --verbose чтобы показать"})`);
  }
  process.exitCode = errors ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
