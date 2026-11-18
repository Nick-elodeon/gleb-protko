/**
 * Neutral codes of the WhatsApp / Telegram buttons (G.3, `08` §2.5): `wa.me/<number>?text=<greeting> [ref:ABCD23]` and
 * `t.me/<bot>?start=ABCD23`. The code names a touch, never a person: no personal data, nothing about a service or a condition.
 */
import { randomInt } from "node:crypto";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
export const REF_LEN = 6;

export function newRefCode(): string {
  let s = "";
  for (let i = 0; i < REF_LEN; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}
const CODE = `[${ALPHABET}]{${REF_LEN}}`;
const IN_TEXT = new RegExp(`\\[ref:(${CODE})\\]`, "i");
const START = new RegExp(`^/start(?:@\\w+)?\\s+(${CODE})\\s*$`, "i");

/** `[ref:ABCD23]` anywhere in the first message of a WhatsApp dialog. */
export const refFromText = (text: string | null | undefined): string | null => (text ? (IN_TEXT.exec(text)?.[1]?.toUpperCase() ?? null) : null);
/** `/start ABCD23` of a Telegram deep link. */
export const refFromStart = (text: string | null | undefined): string | null => (text ? (START.exec(text.trim())?.[1]?.toUpperCase() ?? null) : null);

/** The text of a WhatsApp button: the greeting the person can edit plus the code at the end. */
export const waText = (greeting: string, code: string) => `${greeting.trim()} [ref:${code}]`;
