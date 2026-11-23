/**
 * Upload validation (SPEC §9.3, D-10): the file's own bytes decide what it is, not its name or the browser's MIME.
 * White list: jpeg, png, webp, gif, pdf, docx, xlsx, txt, csv, mp4, mov, m4a, ogg; HEIC is kept as a document.
 * SVG / HTML / XML are refused in any disguise (they can carry scripts). Limits: 25 MB, video 500 MB.
 */
import { UserError } from "../crm/errors";
import { HttpError } from "../auth";

export const MB = 1024 * 1024;
export const LIMIT_FILE = 25 * MB;
export const LIMIT_VIDEO = 500 * MB;
/** Public forms (wave 4). */
export const LIMIT_PUBLIC = 10 * MB;

export type FileKind = "image" | "video" | "audio" | "document";
export type Detected = { type: string; mime: string; ext: string; kind: FileKind; inline: boolean };

const T: Record<string, Detected> = {
  jpeg: { type: "jpeg", mime: "image/jpeg", ext: "jpg", kind: "image", inline: true },
  png: { type: "png", mime: "image/png", ext: "png", kind: "image", inline: true },
  webp: { type: "webp", mime: "image/webp", ext: "webp", kind: "image", inline: true },
  gif: { type: "gif", mime: "image/gif", ext: "gif", kind: "image", inline: false },
  pdf: { type: "pdf", mime: "application/pdf", ext: "pdf", kind: "document", inline: false },
  docx: { type: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx", kind: "document", inline: false },
  xlsx: { type: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx", kind: "document", inline: false },
  txt: { type: "txt", mime: "text/plain", ext: "txt", kind: "document", inline: false },
  csv: { type: "csv", mime: "text/csv", ext: "csv", kind: "document", inline: false },
  mp4: { type: "mp4", mime: "video/mp4", ext: "mp4", kind: "video", inline: false },
  mov: { type: "mov", mime: "video/quicktime", ext: "mov", kind: "video", inline: false },
  m4a: { type: "m4a", mime: "audio/mp4", ext: "m4a", kind: "audio", inline: false },
  ogg: { type: "ogg", mime: "audio/ogg", ext: "ogg", kind: "audio", inline: false },
  heic: { type: "heic", mime: "image/heic", ext: "heic", kind: "document", inline: false },
};

/** Только для переноса архива (Bitrix): старые Word/Excel, PowerPoint и архивы — хранятся приватно и только скачиваются, без просмотра. */
const ARCHIVE: Record<string, Detected> = {
  doc: { type: "doc", mime: "application/msword", ext: "doc", kind: "document", inline: false },
  xls: { type: "xls", mime: "application/vnd.ms-excel", ext: "xls", kind: "document", inline: false },
  ppt: { type: "ppt", mime: "application/vnd.ms-powerpoint", ext: "ppt", kind: "document", inline: false },
  pptx: { type: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx", kind: "document", inline: false },
  odt: { type: "odt", mime: "application/vnd.oasis.opendocument.text", ext: "odt", kind: "document", inline: false },
  ods: { type: "ods", mime: "application/vnd.oasis.opendocument.spreadsheet", ext: "ods", kind: "document", inline: false },
  zip: { type: "zip", mime: "application/zip", ext: "zip", kind: "document", inline: false },
  rar: { type: "rar", mime: "application/vnd.rar", ext: "rar", kind: "document", inline: false },
  "7z": { type: "7z", mime: "application/x-7z-compressed", ext: "7z", kind: "document", inline: false },
  xml: { type: "xml", mime: "application/octet-stream", ext: "xml", kind: "document", inline: false },
  csvRaw: { type: "csv", mime: "application/octet-stream", ext: "csv", kind: "document", inline: false },
  txtRaw: { type: "txt", mime: "application/octet-stream", ext: "txt", kind: "document", inline: false },
};

/** Расширенный список для архива: то, что не прошло основной список, но безопасно хранить как приватный файл «скачать». */
function sniffArchive(b: Buffer, name: string): Detected | null {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) {
    return ext === "xls" ? ARCHIVE.xls : ext === "ppt" ? ARCHIVE.ppt : ARCHIVE.doc;
  }
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    const body = b.toString("latin1");
    if (body.includes("ppt/")) return ARCHIVE.pptx;
    if (body.includes("application/vnd.oasis.opendocument.text")) return ARCHIVE.odt;
    if (body.includes("application/vnd.oasis.opendocument.spreadsheet")) return ARCHIVE.ods;
    return ARCHIVE.zip;
  }
  if (b.length >= 6 && ascii(b, 0, 4) === "Rar!") return ARCHIVE.rar;
  // Выгрузки в старой кодировке (Windows-1257 и т. п.) и XML-счета: текст без нулевых байтов, только скачивание.
  if (/^(csv|txt|xml)$/.test(ext) && !b.subarray(0, 64 * 1024).includes(0)) return ext === "xml" ? ARCHIVE.xml : ext === "csv" ? ARCHIVE.csvRaw : ARCHIVE.txtRaw;
  if (b.length >= 6 && b.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return ARCHIVE["7z"];
  return null;
}

const FORBIDDEN_EXT = /\.(svg|svgz|html?|xhtml|xml|xsl|js|mjs|php|exe|bat|cmd|sh)$/i;
// Точные типы разметки и скриптов. Не просто «xml» в строке: оно есть в типах Word/Excel (…openxmlformats…), и такие файлы отвергались.
const FORBIDDEN_MIME = /(^image\/svg|^text\/html|xhtml|javascript|ecmascript|^text\/xml$|^application\/xml$)/i;
/** В архиве переноса XML-счета (e-rēķins) допустимы: хранятся приватно и отдаются только скачиванием как двоичный файл. */
const FORBIDDEN_EXT_ARCHIVE = /\.(svg|svgz|html?|xhtml|xsl|js|mjs|php|exe|bat|cmd|sh)$/i;

const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString("latin1");

/** Looks like markup (HTML/SVG/XML) — refused even inside a .txt. */
function looksLikeMarkup(b: Buffer) {
  const head = b.subarray(0, 1024).toString("utf8").replace(/^﻿/, "").trimStart().toLowerCase();
  return /^<(\?xml|!doctype|html|svg|head|body|script|iframe|\w+[\s>])/.test(head) || /<svg[\s>]|<script[\s>]/.test(head);
}

function isText(b: Buffer) {
  const sample = b.subarray(0, 64 * 1024);
  if (sample.includes(0)) return false;
  // Valid UTF-8 (a truncated last character in the sample is fine).
  try { new TextDecoder("utf-8", { fatal: true }).decode(sample.length < b.length ? sample.subarray(0, sample.length - 4) : sample); } catch { return false; }
  return true;
}

/** Detect by magic bytes. `name` only disambiguates formats that share a container (zip, text). Null = not allowed. */
export function sniff(b: Buffer, name = ""): Detected | null {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return T.jpeg;
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return T.png;
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return T.webp;
  if (b.length >= 6 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a")) return T.gif;
  if (b.length >= 5 && ascii(b, 0, 5) === "%PDF-") return T.pdf;
  if (b.length >= 4 && ascii(b, 0, 4) === "OggS") return T.ogg;
  if (b.length >= 12 && ascii(b, 4, 8) === "ftyp") {
    const brand = ascii(b, 8, 12);
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return T.heic;
    if (/^M4A /.test(brand)) return T.m4a;
    if (brand === "qt  ") return T.mov;
    return T.mp4; // isom, mp41, mp42, avc1, iso*, M4V …
  }
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    const body = b.toString("latin1");
    if (body.includes("word/")) return T.docx;
    if (body.includes("xl/")) return T.xlsx;
    return null; // other zips (and macros-enabled tricks) are not on the list
  }
  if (isText(b) && !looksLikeMarkup(b)) return ext === "csv" ? T.csv : T.txt;
  return null;
}

export type UploadInput = { buf: Buffer; name?: string | null; mime?: string | null; size?: number; limitBytes?: number; archive?: boolean };

/**
 * Validate an upload; throws UserError (422/413) with a message for the person. Returns what the file really is:
 * use `mime`/`ext` from the result (never the client's), `kind` for assets.kind, `inline` for Content-Disposition.
 */
export function validateUpload(f: UploadInput): Detected {
  const name = (f.name ?? "").trim();
  const size = f.size ?? f.buf.length;
  if (!size) throw new UserError(`${name || "Файл"}: файл пустой.`, 422);
  const forbidden = f.archive ? FORBIDDEN_EXT_ARCHIVE.test(name) || (FORBIDDEN_MIME.test(f.mime ?? "") && !/xml$/i.test(f.mime ?? "")) : FORBIDDEN_EXT.test(name) || FORBIDDEN_MIME.test(f.mime ?? "");
  if (forbidden) {
    throw new UserError(`${name || "Файл"}: такие файлы (SVG, HTML, XML, скрипты) загружать нельзя. Сохраните как PDF или картинку JPG/PNG.`, 422);
  }
  const d = sniff(f.buf, name) ?? (f.archive ? sniffArchive(f.buf, name) : null);
  if (!d) {
    throw new UserError(`${name || "Файл"}: этот формат не поддерживается. Можно: фото (JPG, PNG, WEBP, GIF, HEIC), PDF, Word, Excel, TXT, CSV, видео MP4/MOV, аудио M4A/OGG.`, 422);
  }
  const limit = f.limitBytes ?? (d.kind === "video" ? LIMIT_VIDEO : LIMIT_FILE);
  if (size > limit) throw new HttpError(413, `${name || "Файл"}: больше ${Math.round(limit / MB)} МБ. Сожмите файл или загрузите ссылкой.`);
  return d;
}
