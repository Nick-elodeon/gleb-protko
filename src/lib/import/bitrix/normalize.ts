/** Чистые преобразования данных Bitrix REST: телефоны, деньги, даты, тексты, свои поля, чувствительность. Без базы. */
import { createHash } from "node:crypto";
import type { CustomValue, StageSemantics } from "@/lib/db/schema";

export type Raw = Record<string, unknown>;

export const str = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "string" ? v.trim() : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
/** ID Bitrix: «0», пусто и null — нет ссылки. */
export const idOf = (v: unknown): string | null => { const s = str(v); return s && s !== "0" ? s : null; };

/** Устойчивый JSON (ключи по алфавиту) и его sha256: одинаковый объект — одинаковый хэш. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as Raw).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Raw)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export const hashOf = (v: unknown) => createHash("sha256").update(stableJson(v)).digest("hex");

/** Телефон в E.164; Латвия (+371) по умолчанию для 8 цифр. null — не похоже на номер. */
export function toE164(raw: unknown): string | null {
  const s = str(raw);
  if (!s) return null;
  let d = s.replace(/[^\d+]/g, "");
  if (d.startsWith("00")) d = `+${d.slice(2)}`;
  if (d.startsWith("+")) d = `+${d.slice(1).replace(/\+/g, "")}`;
  const digits = d.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  if (d.startsWith("+")) return `+${digits}`;
  if (digits.length === 8) return `+371${digits}`;
  if (digits.length === 11 && digits.startsWith("371")) return `+${digits}`;
  return `+${digits}`;
}

export function normEmail(raw: unknown): string | null {
  const s = str(raw).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

/** «1250.50», «1500|EUR», 12.3 → центы (без ошибок плавающей точки). */
export function toCents(raw: unknown): number {
  const s = str(raw).split("|")[0].replace(/\s/g, "").replace(",", ".");
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return 0;
  const neg = s.startsWith("-");
  const [i, f = ""] = s.replace("-", "").split(".");
  const cents = Number(i) * 100 + Number((f + "00").slice(0, 2)) + (Number(f[2] ?? 0) >= 5 ? 1 : 0);
  return neg ? -cents : cents;
}
export const centsToNumeric = (c: number) => (c / 100).toFixed(2);

/** Дата Bitrix («2024-05-01T12:30:00+03:00», «2024-05-01», «01.05.2024») → Date или null. */
export function toDate(raw: unknown): Date | null {
  const s = str(raw);
  if (!s) return null;
  const ru = /^(\d{2})\.(\d{2})\.(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  const d = ru ? new Date(`${ru[3]}-${ru[2]}-${ru[1]}T${ru[4] ?? "00"}:${ru[5] ?? "00"}:${ru[6] ?? "00"}+02:00`) : new Date(s);
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1900 ? null : d;
}
/** Только дата (день рождения): YYYY-MM-DD по дате источника, без сдвига поясом. */
export function toDay(raw: unknown): string | null {
  const s = str(raw);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const ru = iso ? null : /^(\d{2})\.(\d{2})\.(\d{4})/.exec(s);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : ru ? [ru[3], ru[2], ru[1]] : [];
  if (!y) return null;
  return Number(y) > 1900 && Number(y) < 2100 ? `${y}-${m}-${d}` : null;
}

const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&apos;": "'" };
/** Текст письма без HTML-мусора: стили, скрипты, теги, цитаты-подписи остаются текстом; пустые строки схлопываются. */
export function htmlToText(raw: unknown): string {
  let s = str(raw);
  if (!s) return "";
  s = s.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n").replace(/<li[^>]*>/gi, "• ");
  s = s.replace(/<[^>]+>/g, "");
  s = s.replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (m) => ENTITIES[m] ?? m).replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)));
  return s.split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
/** Комментарий таймлайна / описание дела: BB-коды и HTML → текст. */
export function bbToText(raw: unknown): string {
  return htmlToText(str(raw).replace(/\[(\/?)(b|i|u|s|quote|code|color|size|font|url|img|list|\*|p|table|tr|td|user|disk file id)[^\]]*\]/gi, (m, close, tag) => (/^(p|tr|quote)$/i.test(tag) && close ? "\n" : "")));
}

// ------------------------------------------------------------------ свои поля

export type FieldDef = { code: string; label: string; type: string; multiple: boolean; items: Record<string, string>; sensitive: boolean; service: boolean; sort: number };

/** Персональный код, паспорт: шифруем всегда. */
const PERSONAL_RE = /персональн\S*\s*код|паспорт|personas\s*kod|personal\s*(id|code)|passport|id\s*karte|удостоверени\S* личн/i;
/** Банковский счёт / IBAN (не «счёт на оплату»). */
const ACCOUNT_RE = /iban|банковск\S*\s*сч[её]т|расч[её]тн\S*\s*сч[её]т|сч[её]т\s*в\s*банке|номер\s*сч[её]та|^\s*сч[её]т\s*$|bankas\s*kont|konta\s*numur|norēķinu\s*kont|bank\s*account|account\s*(no|number)|banking\s*details|банковские\s*реквизиты/i;
/** Значения, которые выдают себя сами: латвийский персональный код (ДДММГГ-ХХХХХ) и IBAN. */
const PERSONAL_VALUE_RE = /(?<!\d)\d{6}-\d{5}(?!\d)/;
const IBAN_VALUE_RE = /(?<![A-Z0-9])[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?(?![A-Z0-9])/;
/** Служебные и мусорные поля: тесты, «A/B/C/D», дубли стадий для отчётов. */
const SERVICE_RE = /тест|test|^\s*[a-dа-г]\s*$|^\s*[a-d](\s*[/,]\s*[a-d])+\s*$|дубл|для\s*отч[её]т|копия\s*стади|служебн|^\s*поле\s*\d*\s*$|^\s*uf_crm/i;

/** Скрыть в тексте значения, которые выдают себя (персональный код, IBAN): `hit` — было что скрывать. */
export function maskSensitive(text: string, mark: string): { text: string; hit: boolean } {
  let hit = false;
  const out = text
    .replace(new RegExp(PERSONAL_VALUE_RE.source, "g"), () => { hit = true; return mark; })
    .replace(new RegExp(IBAN_VALUE_RE.source, "gi"), (m) => (IBAN_VALUE_RE.test(m.toUpperCase()) ? ((hit = true), mark) : m));
  return { text: out, hit };
}

export const isSensitiveLabel = (label: string) => PERSONAL_RE.test(label) || ACCOUNT_RE.test(label);
export const isSensitiveValue = (v: unknown) => typeof v === "string" && (PERSONAL_VALUE_RE.test(v) || IBAN_VALUE_RE.test(v.toUpperCase()));
export const isServiceLabel = (label: string) => SERVICE_RE.test(label);
export const isAccountLabel = (label: string) => ACCOUNT_RE.test(label);

/** crm.*.fields → описание поля. Подпись: formLabel → listLabel → title. */
export function fieldDef(code: string, f: Raw, sort = 0): FieldDef {
  const label = str(f.formLabel) || str(f.listLabel) || str(f.editFormLabel) || str(f.title) || code;
  const items: Record<string, string> = {};
  if (Array.isArray(f.items)) for (const it of f.items as Raw[]) { const id = str(it.ID); if (id) items[id] = str(it.VALUE); }
  const custom = code.startsWith("UF_");
  return {
    code, label, type: str(f.type) || "string", multiple: f.isMultiple === true || f.isMultiple === "Y", items,
    sensitive: isSensitiveLabel(label), service: custom && (label === code || isServiceLabel(label)), sort,
  };
}

export type Lookups = { userName: (bxId: string) => string | null; statusName: (entityId: string, statusId: string) => string | null };

const empty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0) || v === false;

type FileRef = { id: string; name?: string; url?: string };
function fileRef(v: unknown): FileRef | null {
  if (!v || typeof v !== "object") { const id = str(v); return id ? { id } : null; }
  const o = v as Raw;
  const id = str(o.id ?? o.ID);
  if (!id) return null;
  const url = str(o.downloadUrl ?? o.DOWNLOAD_URL ?? o.showUrl ?? o.SHOW_URL);
  const name = str(o.name ?? o.NAME ?? o.ORIGINAL_NAME);
  return { id, ...(name ? { name } : {}), ...(url ? { url } : {}) };
}

/** Значение своего поля в виде для карточки. null — пустое (не сохраняем и не показываем). */
export function customValue(def: FieldDef, raw: unknown, look: Lookups): CustomValue["value"] | null {
  if (empty(raw)) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  switch (def.type) {
    case "file": {
      const files = list.map(fileRef).filter((x): x is FileRef => !!x);
      return files.length ? { files } : null;
    }
    case "enumeration": {
      const vals = list.map((x) => def.items[str(x)] ?? str(x)).filter(Boolean);
      return vals.length ? (def.multiple ? vals : vals[0]) : null;
    }
    case "boolean": {
      const b = list[0] === true || ["1", "Y", "true"].includes(str(list[0]));
      return b ? true : null;
    }
    case "money": {
      const [amount, currency] = str(list[0]).split("|");
      if (!amount) return null;
      return { cents: toCents(amount), currency: currency || "EUR" };
    }
    case "double": case "integer": {
      const n = Number(str(list[0]).replace(",", "."));
      return Number.isFinite(n) && str(list[0]) !== "" ? n : null;
    }
    case "employee": {
      const names = list.map((x) => look.userName(str(x)) ?? str(x)).filter(Boolean);
      return names.length ? (def.multiple ? names : names[0]) : null;
    }
    case "crm_status": {
      const vals = list.map((x) => look.statusName("", str(x)) ?? str(x)).filter(Boolean);
      return vals.length ? (def.multiple ? vals : vals[0]) : null;
    }
    case "address": {
      const vals = list.map((x) => str(x).split("|")[0]).filter(Boolean);
      return vals.length ? (def.multiple ? vals : vals[0]) : null;
    }
    default: {
      const vals = list.map((x) => (typeof x === "object" && x ? stableJson(x) : str(x))).filter(Boolean);
      return vals.length ? (def.multiple ? vals : vals[0]) : null;
    }
  }
}

/** Текст значения для шифрования (чувствительное поле). */
export const plainOf = (raw: unknown): string => (Array.isArray(raw) ? raw.map(str).filter(Boolean).join("; ") : str(raw));

// ------------------------------------------------------------------ справочники

/** crm.status.list → семантика этапа. */
export function semanticsOf(s: Raw): StageSemantics {
  const extra = (s.EXTRA && typeof s.EXTRA === "object" ? s.EXTRA : {}) as Raw;
  const sem = str(extra.SEMANTICS || s.SEMANTICS).toLowerCase();
  if (sem === "success" || sem === "s") return "won";
  if (sem === "failure" || sem === "apology" || sem === "f") return "lost";
  const id = str(s.STATUS_ID);
  if (/(^|:)(WON|CONVERTED)$/.test(id)) return "won";
  if (/(^|:)(LOSE|JUNK|APOLOGY)$/.test(id)) return "lost";
  return "process";
}
/** Ключ этапа без «:» («C2:NEW» → «C2_NEW»). */
export const stageKeyOf = (statusId: string) => statusId.replace(/[^A-Za-z0-9_-]/g, "_") || "_";
/** ENTITY_ID этапов сделки: DEAL_STAGE — воронка 0, DEAL_STAGE_7 — воронка 7. */
export function dealCategoryOfEntity(entityId: string): string | null {
  if (entityId === "DEAL_STAGE") return "0";
  const m = /^DEAL_STAGE_(\d+)$/.exec(entityId);
  return m ? m[1] : null;
}
export const pipelineKeyOf = (categoryId: string) => `bx${categoryId}`;
export const LEADS_PIPELINE = "leads";

/** Канал панели по источнику Bitrix (код и название). Подробный источник хранится отдельно (source_detail). */
export function channelOf(sourceId: string, sourceName: string): "instagram" | "whatsapp" | "telegram" | "email" | "phone" | "web" | null {
  const s = `${sourceId} ${sourceName}`;
  if (/instagram/i.test(s)) return "instagram";
  if (/whats\s*app/i.test(s)) return "whatsapp";
  if (/telegram/i.test(s)) return "telegram";
  if (/^EMAIL\b|e-?mail|почт/i.test(s)) return "email";
  if (/^(CALL|CALLBACK)\b|звон|телефон/i.test(s)) return "phone";
  if (/^(WEB|WEBFORM|STORE)\b|сайт|форм|vietn/i.test(s)) return "web";
  return null;
}

/** Канал переписки по коннектору открытой линии Bitrix: остальное (онлайн-чат сайта, Viber, Facebook…) — «сайт». */
export function olChannelOf(connector: unknown): "whatsapp" | "telegram" | "instagram" | "web" {
  const s = str(connector).toLowerCase();
  if (/whats\s*app|wazzup|edna|twilio/.test(s)) return "whatsapp";
  if (/telegram/.test(s)) return "telegram";
  if (/instagram|^ig\b/.test(s)) return "instagram";
  return "web";
}

/** Язык карточки по значению поля «Язык». */
export function langOf(v: unknown): "lv" | "ru" | "en" | null {
  const s = str(Array.isArray(v) ? v[0] : v).toLowerCase();
  if (!s) return null;
  if (/^(lv|lat|лат|latv)/.test(s)) return "lv";
  if (/^(ru|rus|рус|krie)/.test(s)) return "ru";
  if (/^(en|eng|англ|ang)/.test(s)) return "en";
  return null;
}
export const LANG_LABEL_RE = /язык|valoda|language/i;
export const REGNO_LABEL_RE = /pvn|рег\S*\s*(№|номер|nr)|reg\.?\s*(nr|no|номер)|регистрац\S*\s*номер|vat|ИНН|НДС/i;
export const LEGAL_ADDRESS_LABEL_RE = /юр\S*\s*адрес|juridisk\S*\s*adres|legal\s*address/i;
export const BANK_LABEL_RE = /^\s*(банк|banka|bank)(\s*name|\s*название|\s*nosaukums)?\s*$/i;
