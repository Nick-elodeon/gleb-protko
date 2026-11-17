/**
 * Bytes → text for bank files: UTF-8 (with or without BOM), UTF-16 with BOM, Windows-1257 (Baltic) and Windows-1251 (Cyrillic).
 * The file is only decoded in memory; nothing is sent anywhere.
 */
import { UserError } from "../crm/errors";
import { MAX_FILE_BYTES } from "./types";

export type Decoded = { text: string; encoding: "utf-8" | "utf-16le" | "utf-16be" | "windows-1257" | "windows-1251" | string };

const LV = /[āčēģīķļņšūžĀČĒĢĪĶĻŅŠŪŽ]/g;
const CYR = /[Ѐ-ӿ]/g;

/** Basic guard shared by every format: size, empty file, spreadsheets / archives / binaries get a readable refusal. */
export function assertTextFile(buf: Buffer): void {
  if (buf.length === 0) throw new UserError("Файл пустой: выберите выписку, скачанную из интернет-банка.", 422);
  if (buf.length > MAX_FILE_BYTES) throw new UserError(`Файл больше 5 МБ (${(buf.length / 1048576).toFixed(1).replace(".", ",")} МБ). Скачайте выписку за более короткий период.`, 422);
  if (buf[0] === 0x50 && buf[1] === 0x4b) throw new UserError("Это архив или файл Excel (XLSX). Сохраните выписку как CSV или скачайте её в формате camt.053 (XML).", 422);
  if (buf.subarray(0, 4).toString("latin1") === "%PDF") throw new UserError("Это PDF. Для сопоставления нужна выписка в формате CSV или camt.053 (XML).", 422);
  const bom16 = (buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff);
  if (!bom16) {
    const head = buf.subarray(0, Math.min(buf.length, 4096));
    if (head.includes(0)) throw new UserError("Файл не похож на текстовую выписку (двоичные данные). Нужен CSV или camt.053 (XML).", 422);
  }
}

export function decodeBytes(buf: Buffer, hint?: string | null): Decoded {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: new TextDecoder("utf-8").decode(buf.subarray(3)), encoding: "utf-8" };
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(buf.subarray(2)), encoding: "utf-16le" };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(buf.subarray(2)), encoding: "utf-16be" };
  const declared = hint?.trim().toLowerCase();
  if (declared && declared !== "utf-8" && declared !== "utf8") {
    try { return { text: new TextDecoder(declared).decode(buf), encoding: declared }; } catch { /* unknown label: guess below */ }
  }
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "utf-8" }; } catch { /* not UTF-8 */ }
  const b57 = new TextDecoder("windows-1257").decode(buf);
  const b51 = new TextDecoder("windows-1251").decode(buf);
  const cyr = (b51.match(CYR) ?? []).length;
  const letters = (b51.match(/\p{L}/gu) ?? []).length || 1;
  const lv = (b57.match(LV) ?? []).length;
  // Cyrillic text read as 1257 gives Latvian-looking noise and vice versa: prefer the reading with more «own» letters.
  if (cyr / letters > 0.3 && cyr > lv * 2) return { text: b51, encoding: "windows-1251" };
  return { text: b57, encoding: "windows-1257" };
}
