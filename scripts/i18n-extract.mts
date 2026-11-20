#!/usr/bin/env -S npx tsx
/**
 * Вынос русских строк в словари (03-spec §9, П10): `npx tsx scripts/i18n-extract.mts [--dry] файлы…`
 *
 * По AST (TypeScript) находит строки с кириллицей в JSX-тексте, атрибутах, литералах и шаблонах, кладёт их в `src/messages/ru/<раздел>.json`
 * и заменяет в коде на `t("ключ", { параметры })`. Что не удалось вынести безопасно (сравнения, `case`, ключи объектов, строки верхнего уровня
 * вне объекта, нестроковые параметры в JSX) — в список «вручную» (`--manual файл`), код там не меняется.
 * Проверка равенства: для каждой замены строка из словаря с тестовыми параметрами сравнивается с тем, что давал исходный код.
 * Склонение `plural(n, "а", "б", "в")` и шаблон `${n} ${plural(n, …)}` превращаются в ICU-ветки `{n, plural, one{…} few{…} many{…} other{…}}`.
 */
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import { format } from "../src/i18n/core";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const dry = args.includes("--dry");
/** Только тексты исключений (`new UserError("…")`): остальное в файле — данные БД или логика, их не переводим. */
const errorsOnly = args.includes("--errors-only");
const manualOut = args.includes("--manual") ? args[args.indexOf("--manual") + 1] : null;
const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--manual").map((f) => path.resolve(f));
const CY = /[А-Яа-яЁё]/;

const cfgPath = path.join(ROOT, "tsconfig.json");
const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(cfgPath, ts.sys.readFile).config, ts.sys, ROOT);
const program = ts.createProgram(files, { ...cfg.options, noEmit: true, incremental: false });
const checker = program.getTypeChecker();

type Tok = { k: "text"; s: string } | { k: "expr"; node: ts.Expression } | { k: "plural"; n: ts.Expression; forms: [string, string, string]; withN: boolean };
type Unit = {
  file: string; start: number; end: number; tokens: Tok[]; ctx: "expr" | "jsxrun" | "attr" | "getter"; getterName?: string;
  text: string; params: { name: string; node: ts.Expression }[]; key?: string; sample?: () => [Record<string, string | number>, string];
};
const manual: string[] = [];
const units: Unit[] = [];

const ENT: Record<string, string> = { nbsp: " ", mdash: "—", ndash: "–", laquo: "«", raquo: "»", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", hellip: "…", times: "×", middot: "·", bull: "•", rarr: "→", larr: "←", euro: "€", deg: "°" };
function decodeEntities(s: string, where: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    if (ENT[e] !== undefined) return ENT[e];
    manual.push(`${where}: неизвестная сущность ${m}`); return m;
  });
}
function cleanJsx(text: string): string {
  const lines = text.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  lines.forEach((l, i) => { if (/[^ \t]/.test(l)) lastNonEmpty = i; });
  let str = "";
  lines.forEach((line, i) => {
    let tr = line.replace(/\t/g, " ");
    if (i !== 0) tr = tr.replace(/^[ ]+/, "");
    if (i !== lines.length - 1) tr = tr.replace(/[ ]+$/, "");
    if (tr) { if (i !== lastNonEmpty) tr += " "; str += tr; }
  });
  return str;
}
const esc = (s: string) => s.replace(/([{}])/g, "\\$1");

const isErrorArg = (n: ts.Node): boolean => { for (let p: ts.Node | undefined = n.parent; p && !ts.isStatement(p); p = p.parent) if (ts.isNewExpression(p) && /(Error|NotFound)$/.test(p.expression.getText())) return true; return false; };
const isFn = (n: ts.Node) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n);
const inFn = (n: ts.Node) => { for (let p = n.parent; p; p = p.parent) if (isFn(p) || (ts.isPropertyDeclaration(p) && !p.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword))) return true; return false; };
const inType = (n: ts.Node) => { for (let p: ts.Node | undefined = n.parent; p; p = p.parent) { if (ts.isTypeNode(p) || ts.isTypeAliasDeclaration(p) || ts.isInterfaceDeclaration(p)) return true; if (ts.isStatement(p)) return false; } return false; };
const KEYLIKE = new Set(["value", "id", "key", "kind", "type", "status", "code", "ruleKey", "slug", "name_key"]);
const CMP_METHODS = new Set(["includes", "startsWith", "endsWith", "indexOf", "lastIndexOf", "test", "match", "split", "localeCompare", "has", "get", "replaceAll", "replace", "search"]);

function skipReason(n: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression): string | null {
  const p = n.parent;
  if (inType(n)) return "тип";
  if (ts.isCaseClause(p)) return "case";
  if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(p.operatorToken.kind)) return "сравнение";
  if (ts.isElementAccessExpression(p) && p.argumentExpression === n) return "индекс";
  if (ts.isPropertyAssignment(p) && p.name === n) return "ключ объекта";
  if (ts.isComputedPropertyName(p) || ts.isEnumMember(p) || ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isTaggedTemplateExpression(p)) return "служебное";
  if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && CMP_METHODS.has(p.expression.name.text) && p.arguments[0] === n) return `аргумент .${p.expression.name.text}()`;
  if (ts.isNewExpression(p) && p.expression.getText() === "RegExp") return "RegExp";
  if (ts.isArrayLiteralExpression(p) && ts.isPropertyAccessExpression(p.parent) && CMP_METHODS.has(p.parent.name.text)) return "список для .includes()";
  if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && KEYLIKE.has(p.name.text) && !(p.name.text === "value" && ts.isObjectLiteralExpression(p.parent) && p.parent.properties.some((q) => ts.isPropertyAssignment(q) && q.name.getText() === "label"))) return `поле ${p.name.text} (данные?)`;
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && ["Error"].includes(p.expression.text) === false && /^(require|import)$/.test(p.expression.text)) return "служебное";
  return null;
}

const camelize = (x: string): string => x.replace(/[^A-Za-z0-9]+(\w)/g, (_, c: string) => c.toUpperCase()).replace(/^[A-Z0-9_]+$/, (m) => m.toLowerCase().replace(/_(\w)/g, (_2, c: string) => c.toUpperCase()));
const firstName = (e: ts.Node): string => {
  let found = "";
  const v = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n)) { n.arguments.forEach(v); if (!found && ts.isPropertyAccessExpression(n.expression)) v(n.expression.expression); return; }
    if (ts.isPropertyAccessExpression(n)) { found = n.name.text; return; }
    if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression)) { found = n.argumentExpression.text; return; }
    if (ts.isIdentifier(n) && !["undefined", "String", "Number"].includes(n.text)) { found = n.text; return; }
    ts.forEachChild(n, v);
  };
  v(e);
  return found;
};
const paramName = (e: ts.Expression, used: Map<string, string>): string => {
  const text = e.getText();
  for (const [k, v] of used) if (v === text) return k;
  let base = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ts.isElementAccessExpression(e) && ts.isStringLiteral(e.argumentExpression) ? e.argumentExpression.text : firstName(e);
  base = camelize(base);
  if (!/^[A-Za-z_]\w*$/.test(base)) base = "p";
  let nm = base, i = 2;
  while (used.has(nm)) nm = `${base}${i++}`;
  used.set(nm, text);
  return nm;
};

const isPluralCall = (e: ts.Node): e is ts.CallExpression =>
  ts.isCallExpression(e) && ts.isIdentifier(e.expression) && /^plural/i.test(e.expression.text) && e.arguments.length === 4 &&
  e.arguments.slice(1).every((a) => (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) && true);

/** Склеивает «${n} ${plural(n, …)}» и превращает одиночный plural в токен-склонение. */
function mergePlurals(tokens: Tok[]): Tok[] {
  const out: Tok[] = [];
  for (const tk of tokens) {
    if (tk.k === "expr" && isPluralCall(tk.node)) {
      const c = tk.node as ts.CallExpression;
      const forms = c.arguments.slice(1).map((a) => (a as ts.StringLiteral).text) as [string, string, string];
      const n = c.arguments[0];
      const L = out.length;
      if (L >= 2 && out[L - 1].k === "text" && (out[L - 1] as { s: string }).s === " " && out[L - 2].k === "expr" && (out[L - 2] as { node: ts.Expression }).node.getText() === n.getText()) {
        out.splice(L - 2, 2, { k: "plural", n, forms, withN: true });
      } else out.push({ k: "plural", n, forms, withN: false });
    } else out.push(tk);
  }
  // склейка соседних текстов
  const merged: Tok[] = [];
  for (const tk of out) { const l = merged[merged.length - 1]; if (tk.k === "text" && l && l.k === "text") l.s += tk.s; else merged.push(tk.k === "text" ? { ...tk } : tk); }
  return merged;
}

function build(tokens: Tok[], u: Pick<Unit, "text" | "params" | "sample">): void {
  const used = new Map<string, string>();
  let msg = "";
  const samples: Record<string, string | number> = {};
  let expected = "";
  let sampleI = 0;
  const sampleOf = (name: string, asNumber: boolean): string | number => (name in samples ? samples[name] : (samples[name] = asNumber ? [1, 2, 5, 11, 21, 24, 0][sampleI++ % 7] : `«v${sampleI++}»`));
  const expectedParts: ((s: Record<string, string | number>) => string)[] = [];
  for (const tk of tokens) {
    if (tk.k === "text") { msg += esc(tk.s); expectedParts.push(() => tk.s); }
    else if (tk.k === "expr") { const nm = paramName(tk.node, used); msg += `{${nm}}`; expectedParts.push((s) => String(s[nm])); sampleOf(nm, false); }
    else {
      const nm = paramName(tk.n, used);
      const [a, b, c] = tk.forms;
      const br = (w: string) => (tk.withN ? `{${nm}} ${esc(w)}` : esc(w));
      msg += `{${nm}, plural, one{${br(a)}} few{${br(b)}} many{${br(c)}} other{${br(c)}}}`;
      sampleOf(nm, true);
      expectedParts.push((s) => { const x = Number(s[nm]); const m = x % 100, d = x % 10; const w = m > 10 && m < 20 ? c : d === 1 ? a : d >= 2 && d <= 4 ? b : c; return tk.withN ? `${x} ${w}` : w; });
    }
  }
  u.text = msg;
  u.params = [...used].map(([name]) => ({ name, node: tokens.flatMap((t) => (t.k === "expr" ? [t.node] : t.k === "plural" ? [t.n] : [])).find((n) => n.getText() === used.get(name))! }));
  u.sample = () => { const exp = expectedParts.map((f) => f(samples)).join(""); return [samples, exp]; };
}

// ---------- сбор ----------
type FileCtx = { sf: ts.SourceFile; file: string; edits: { start: number; end: number; unit: Unit }[] };
const ctxs: FileCtx[] = [];

function collect(file: string) {
  const sf = program.getSourceFile(file)!;
  const ctx: FileCtx = { sf, file, edits: [] };
  ctxs.push(ctx);
  const rel = path.relative(ROOT, file);
  const where = (n: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const addUnit = (u: Unit) => { units.push(u); ctx.edits.push({ start: u.start, end: u.end, unit: u }); };

  const stringType = (e: ts.Expression): boolean => {
    const t = checker.getTypeAtLocation(e);
    const ok = (x: ts.Type): boolean => (x.isUnion() ? x.types.every(ok) : !!(x.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike)));
    return ok(t);
  };

  const visit = (n: ts.Node) => {
    // --- JSX: прогоны текста и выражений
    if (!errorsOnly && (ts.isJsxElement(n) || ts.isJsxFragment(n))) {
      const ch = n.children;
      let i = 0;
      while (i < ch.length) {
        // собираем максимальный прогон из текста и «простых» выражений
        const run: ts.JsxChild[] = [];
        let j = i;
        for (; j < ch.length; j++) {
          const c = ch[j];
          if (ts.isJsxText(c)) { run.push(c); continue; }
          if (ts.isJsxExpression(c) && c.expression && !c.dotDotDotToken) {
            const e = c.expression;
            if (ts.isStringLiteral(e) && e.text === " ") { run.push(c); continue; }
            if (!ts.isJsxElement(e) && !ts.isJsxFragment(e) && !ts.isJsxSelfClosingElement(e) && (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isCallExpression(e) || ts.isElementAccessExpression(e) || ts.isBinaryExpression(e) || ts.isParenthesizedExpression(e) || ts.isTemplateExpression(e)) && stringType(e) && !CY.test(ts.isTemplateExpression(e) ? "" : "")) { run.push(c); continue; }
          }
          break;
        }
        const from = i;
        i = Math.max(j, i + 1);
        if (!run.length) continue;
        // обрезаем края: пустой текст с переводом строки не входит
        const isBlank = (c: ts.JsxChild) => ts.isJsxText(c) && cleanJsx(c.text) === "";
        let a = 0, b = run.length;
        while (a < b && isBlank(run[a])) a++;
        while (b > a && isBlank(run[b - 1])) b--;
        const core = run.slice(a, b);
        if (!core.some((c) => ts.isJsxText(c) && CY.test(decodeEntities(cleanJsx(c.text), "")))) continue;
        const tokens: Tok[] = [];
        let bad = false;
        for (const c of core) {
          if (ts.isJsxText(c)) tokens.push({ k: "text", s: decodeEntities(cleanJsx(c.text), where(c)) });
          else if (ts.isStringLiteral((c as ts.JsxExpression).expression!) && ((c as ts.JsxExpression).expression as ts.StringLiteral).text === " ") tokens.push({ k: "text", s: " " });
          else tokens.push({ k: "expr", node: (c as ts.JsxExpression).expression! });
        }
        if (bad) continue;
        const first = core[0], last = core[core.length - 1];
        const lead = ts.isJsxText(first) ? first.text.match(/^[ \t]*(\r\n|\n|\r)?\s*/)![0] : "";
        const trail = ts.isJsxText(last) ? last.text.match(/\s*(\r\n|\n|\r)?[ \t]*$/)![0] : "";
        const start = first.pos + (ts.isJsxText(first) && /[\r\n]/.test(lead) ? lead.length : 0);
        const end = last.end - (ts.isJsxText(last) && /[\r\n]/.test(trail) ? trail.length : 0);
        const u: Unit = { file, start: ts.isJsxText(first) ? start : first.getStart(), end: ts.isJsxText(last) ? end : last.end, tokens: mergePlurals(tokens), ctx: "jsxrun", text: "", params: [] };
        // не трогаем выражения, которые сами уйдут в параметры, но их внутренности обойдём обычным обходом ниже
        build(u.tokens, u);
        addUnit(u);
        void from;
      }
    }
    // --- JSX-атрибут со строкой
    if (!errorsOnly && ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer) && CY.test(n.initializer.text)) {
      const lit = n.initializer;
      const u: Unit = { file, start: lit.getStart(), end: lit.end, tokens: [{ k: "text", s: decodeEntities(lit.text, where(lit)) }], ctx: "attr", text: "", params: [] };
      build(u.tokens, u); addUnit(u);
      return;
    }
    // --- plural(n, "а","б","в") вне шаблона
    if (!errorsOnly && isPluralCall(n) && CY.test(n.arguments.slice(1).map((a) => (a as ts.StringLiteral).text).join(""))) {
      if (!ts.isTemplateSpan(n.parent) && !ts.isJsxExpression(n.parent)) {
        if (!inFn(n)) manual.push(`${where(n)}: plural() на верхнем уровне`);
        else { const u: Unit = { file, start: n.getStart(), end: n.end, tokens: mergePlurals([{ k: "expr", node: n }]), ctx: "expr", text: "", params: [] }; build(u.tokens, u); addUnit(u); }
      }
    }
    // --- шаблон со склейкой
    if (ts.isTemplateExpression(n) && CY.test(n.getText()) && (!errorsOnly || isErrorArg(n))) {
      const tokens: Tok[] = [];
      tokens.push({ k: "text", s: n.head.text });
      for (const sp of n.templateSpans) { tokens.push({ k: "expr", node: sp.expression }); tokens.push({ k: "text", s: sp.literal.text }); }
      const sr = skipReason(n);
      if (sr) manual.push(`${where(n)}: шаблон — ${sr}`);
      else if (!inFn(n) && !(ts.isPropertyAssignment(n.parent) && ts.isObjectLiteralExpression(n.parent.parent))) manual.push(`${where(n)}: шаблон на верхнем уровне`);
      else {
        const u: Unit = { file, start: n.getStart(), end: n.end, tokens: mergePlurals(tokens.filter((t) => !(t.k === "text" && t.s === ""))), ctx: !inFn(n) ? "getter" : "expr", text: "", params: [] };
        if (u.ctx === "getter") { const pa = n.parent as ts.PropertyAssignment; u.start = pa.getStart(); u.end = pa.end; u.getterName = pa.name.getText(); }
        build(u.tokens, u); addUnit(u);
      }
    }
    // --- обычные строки
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && CY.test(n.text) && (!errorsOnly || isErrorArg(n)) && !ts.isJsxAttribute(n.parent) && !ts.isImportDeclaration(n.parent) && !(ts.isCallExpression(n.parent) && isPluralCall(n.parent)) && !(ts.isTemplateSpan(n.parent))) {
      const sr = skipReason(n);
      if (sr) manual.push(`${where(n)}: «${n.text.slice(0, 40)}» — ${sr}`);
      else if (!inFn(n)) {
        const p = n.parent;
        if (ts.isPropertyAssignment(p) && p.initializer === n && ts.isObjectLiteralExpression(p.parent) && !ts.isComputedPropertyName(p.name)) {
          const u: Unit = { file, start: p.getStart(), end: p.end, tokens: [{ k: "text", s: n.text }], ctx: "getter", getterName: p.name.getText(), text: "", params: [] };
          build(u.tokens, u); addUnit(u);
        } else manual.push(`${where(n)}: «${n.text.slice(0, 40)}» — верхний уровень вне объекта`);
      } else {
        const u: Unit = { file, start: n.getStart(), end: n.end, tokens: [{ k: "text", s: n.text }], ctx: "expr", text: "", params: [] };
        build(u.tokens, u); addUnit(u);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
for (const f of files) collect(f);

// ---------- ключи ----------
const TR: Record<string, string> = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" };
/** Текст для имени ключа: без параметров, в склонении берётся первая форма. */
const slugSource = (text: string): string => {
  let out = "", i = 0;
  while (i < text.length) {
    if (text[i] === "\\") { i += 2; continue; }
    if (text[i] === "{") {
      let depth = 1, j = i + 1;
      while (j < text.length && depth) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
      const inner = text.slice(i + 1, j - 1);
      const m = /^[^,]+,\s*plural,[\s\S]*?one\{([\s\S]*)/.exec(inner);
      if (m) { let d = 1, k = 0; while (k < m[1].length && d) { if (m[1][k] === "{") d++; else if (m[1][k] === "}") d--; k++; } out += " " + slugSource(m[1].slice(0, k - 1)) + " "; } else out += " ";
      i = j; continue;
    }
    out += text[i++];
  }
  return out;
};
const slugOf = (text: string): string => {
  const words = slugSource(text).toLowerCase().split(/[^a-zа-яё0-9]+/).filter((w) => /[a-zа-яё]/.test(w)).slice(0, 4);
  const lat = words.map((w, i) => { const x = [...w].map((ch) => TR[ch] ?? ch).join(""); return i ? x[0].toUpperCase() + x.slice(1) : x; }).join("");
  return (lat || "t").slice(0, 36);
};
const camel = (s: string) => s.replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase()).replace(/\W/g, "");
function scopeOf(file: string): string {
  const rel = path.relative(ROOT, file);
  let stem = path.basename(rel).replace(/\.\w+$/, "");
  if (["page", "layout", "actions", "route"].includes(stem)) { const dir = path.basename(path.dirname(rel)).replace(/[()\[\]]/g, ""); stem = stem === "actions" ? `${dir}Actions` : dir === "app" || dir === "(app)" || !dir ? "page" : dir; }
  return camel(stem) || "screen";
}
function nsOf(file: string): string {
  const r = path.relative(ROOT, file).replace(/\\/g, "/");
  if (/src\/(lib\/(tgpult|digest|notify)|lib\/bot\.ts)/.test(r)) return "bot";
  if (/src\/components\/(nav|nav-config)\b/.test(r)) return "nav";
  if (/src\/(components\/shell|app\/(error|global-error|not-found))/.test(r)) return "shell";
  if (/autopilot/.test(r)) return "autopilot";
  if (/src\/(components\/approvals|components\/ui\/decision-card|lib\/approvals|lib\/decisions|app\/\(app\)\/decisions)/.test(r)) return "decisions";
  if (/src\/(components\/today|lib\/today|app\/\(app\)\/page)/.test(r)) return "today";
  if (/src\/(components\/(inbox|crm)|app\/\(app\)\/(inbox|crm))\//.test(r)) return "clients";
  if (/src\/(components\/orders|app\/\(app\)\/orders)\//.test(r)) return "orders";
  if (/src\/(components\/tasks|app\/\(app\)\/tasks)\//.test(r)) return "tasks";
  if (/src\/app\/\(app\)\/bookings\//.test(r)) return "bookings";
  return "common";
}

const dictPath = (ns: string) => path.join(ROOT, "src/messages/ru", `${ns}.json`);
const dicts: Record<string, Record<string, string>> = {};
const loadDict = (ns: string) => (dicts[ns] ??= fs.existsSync(dictPath(ns)) ? JSON.parse(fs.readFileSync(dictPath(ns), "utf8")) : {});
const allKeys = new Map<string, string>(); // key → text, по всем словарям
for (const ns of ["common", "nav", "shell", "today", "decisions", "autopilot", "bot", "clients", "orders", "tasks", "bookings"]) for (const [k, v] of Object.entries(loadDict(ns))) allKeys.set(k, v);
const byText = new Map<string, string>(); // ns|text → key (уже существующие)
for (const [k, v] of allKeys) byText.set(`${k.split(".")[0]}|${v}`, k);

// где встречается текст
const where = new Map<string, Set<string>>(); // text → files
const nsSet = new Map<string, Set<string>>();
for (const u of units) { (where.get(u.text) ?? where.set(u.text, new Set()).get(u.text)!).add(u.file); (nsSet.get(u.text) ?? nsSet.set(u.text, new Set()).get(u.text)!).add(nsOf(u.file)); }
const newKeys: Record<string, Record<string, string>> = {};
for (const u of units) {
  let ns = nsOf(u.file);
  const crossNs = (nsSet.get(u.text)?.size ?? 0) > 1 && u.text.length <= 30;
  if (crossNs) ns = "common";
  const existing = byText.get(`${ns}|${u.text}`);
  if (existing) { u.key = existing; continue; }
  const multiFile = (where.get(u.text)?.size ?? 0) > 1;
  const scope = ns === "common" && crossNs ? "common" : multiFile ? "common" : scopeOf(u.file);
  const base = `${ns}.${scope}.${slugOf(u.text)}`;
  let key = base, i = 2;
  while (allKeys.has(key) && allKeys.get(key) !== u.text) key = `${base}${i++}`;
  allKeys.set(key, u.text);
  byText.set(`${ns}|${u.text}`, key);
  u.key = key;
  (newKeys[ns] ??= {})[key] = u.text;
}

// ---------- проверка равенства ----------
let bad = 0;
for (const u of units) {
  const [s, exp] = u.sample!();
  const got = format(u.text, "ru", s);
  if (got !== exp) { bad++; console.error(`НЕ СОВПАДАЕТ ${path.relative(ROOT, u.file)}: ${JSON.stringify(u.text)}\n  ожидалось ${JSON.stringify(exp)}\n  получено   ${JSON.stringify(got)}`); }
}
if (bad) { console.error(`расхождений: ${bad}`); process.exit(2); }

// ---------- правка файлов ----------
function render(ctx: FileCtx, from: number, to: number): string {
  const inside = ctx.edits.filter((e) => e.start >= from && e.end <= to).sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "", pos = from;
  for (const e of inside) {
    if (e.start < pos) continue; // вложена в уже обработанную
    out += ctx.sf.text.slice(pos, e.start) + emit(ctx, e.unit);
    pos = e.end;
  }
  return out + ctx.sf.text.slice(pos, to);
}
const callOf = (ctx: FileCtx, u: Unit, tn: string): string => {
  const ps = u.params.map((p) => { const code = render(ctx, p.node.getStart(), p.node.end); return code === p.name ? p.name : `${p.name}: ${code}`; });
  return ps.length ? `${tn}(${JSON.stringify(u.key)}, { ${ps.join(", ")} })` : `${tn}(${JSON.stringify(u.key)})`;
};
let TN = "t";
function emit(ctx: FileCtx, u: Unit): string {
  const call = callOf(ctx, u, TN);
  if (u.ctx === "attr") return `{${call}}`;
  if (u.ctx === "jsxrun") return `{${call}}`;
  if (u.ctx === "getter") return `get ${u.getterName}() { return ${call}; }`;
  return call;
}
const usedTn = (sf: ts.SourceFile): string => {
  let clash = false;
  const v = (n: ts.Node) => { if (ts.isIdentifier(n) && n.text === "t" && (ts.isParameter(n.parent) || ts.isVariableDeclaration(n.parent) || ts.isBindingElement(n.parent) || ts.isImportSpecifier(n.parent) || ts.isFunctionDeclaration(n.parent))) clash = true; ts.forEachChild(n, v); };
  v(sf);
  return clash ? "tl" : "t";
};

/** Убирает из `import { … }` имена, которые использовались до замены и больше не нужны. */
function dropUnusedImports(before: string, after: string): string {
  const count = (src: string, name: string) => (src.match(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g")) ?? []).length;
  return after.replace(/import\s*\{([^}]*)\}\s*from\s*(["'][^"']+["']);?/g, (whole, list: string, from: string) => {
    if (/@\/i18n/.test(from)) return whole;
    const parts = list.split(",").map((x) => x.trim()).filter(Boolean);
    const keep = parts.filter((p) => { const nm = (p.split(/\s+as\s+/)[1] ?? p).replace(/^type\s+/, "").trim(); return !(count(before, nm) > 1 && count(after, nm) <= 1); });
    if (keep.length === parts.length) return whole;
    return keep.length ? `import { ${keep.join(", ")} } from ${from};` : "";
  }).replace(/\n\n\n+/g, "\n\n");
}

const touched: string[] = [];
for (const ctx of ctxs) {
  if (!ctx.edits.length) continue;
  TN = usedTn(ctx.sf);
  let text = render(ctx, 0, ctx.sf.text.length);
  const hasImport = /from\s+["']@\/i18n["']/.test(ctx.sf.text);
  if (!hasImport) {
    const imp = TN === "t" ? `import { t } from "@/i18n";` : `import { t as ${TN} } from "@/i18n";`;
    const sf2 = ts.createSourceFile(ctx.file, text, ts.ScriptTarget.Latest, true, ctx.file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const lastImport = [...sf2.statements].filter(ts.isImportDeclaration).pop();
    if (lastImport) text = text.slice(0, lastImport.end) + `\n${imp}` + text.slice(lastImport.end);
    else { const m = /^(\s*(?:\/\*[\s\S]*?\*\/\s*)?(?:["']use (?:client|server)["'];?\s*)?)/.exec(text)!; text = m[1] + `${imp}\n` + text.slice(m[1].length); }
  }
  text = dropUnusedImports(ctx.sf.text, text);
  touched.push(path.relative(ROOT, ctx.file));
  if (!dry) fs.writeFileSync(ctx.file, text);
}
if (!dry) for (const [ns, add] of Object.entries(newKeys)) {
  const d = loadDict(ns); Object.assign(d, add);
  const sorted = Object.fromEntries(Object.keys(d).sort().map((k) => [k, d[k]]));
  fs.writeFileSync(dictPath(ns), JSON.stringify(sorted, null, 2) + "\n");
}
if (manualOut) fs.writeFileSync(manualOut, manual.join("\n") + "\n");
console.log(`файлов изменено: ${touched.length}, строк вынесено: ${units.length}, новых ключей: ${Object.values(newKeys).reduce((a, d) => a + Object.keys(d).length, 0)}, вручную: ${manual.length}${dry ? " (dry)" : ""}`);
