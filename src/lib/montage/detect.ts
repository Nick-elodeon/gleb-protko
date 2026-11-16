import type { EntityKind, Word } from './types';
import { isSentenceEnd } from './grouping';

export type Entity = { kind: EntityKind; from: number; to: number; text: string; start: number; end: number };

const strip = (s: string) => s.replace(/^[("'«“]+|[.,;:!?…)"'»”]+$/gu, '');
const NUMBER = /^\d+(?:[.,]\d+)?$/u;
const CURRENCY = new Set(['€', 'eur', 'euro', 'eiro', 'евро', '$', 'usd', '£']);
const UNIT = /^(?:w|kw|v|k|kg|g|mm|cm|m|m2|m²|lm|lux|%|ip\d{2}|h|gadi|годов)$/iu;
const STREET = /^(?:iela|ielā|prospekts|bulvāris|street|st|avenue|ave|улица|ул|проспект)$/iu;
const DOMAIN = /^(?:[\p{L}\d-]+\.)+(?:lv|com|eu|ru|net|org|lt|ee|de|io|app)$/iu;

/** Deterministic entity detection: no language model, same result every run. */
export function detectEntities(words: Word[]): Entity[] {
  const out: Entity[] = [];
  const push = (kind: EntityKind, from: number, to: number, text: string) => out.push({ kind, from, to, text, start: words[from].start, end: words[to].end });

  // Hook: first sentence (or the first 10 words if the speaker never pauses).
  if (words.length) {
    let to = 0;
    while (to < words.length - 1 && to < 9 && !isSentenceEnd(words[to].text)) to++;
    const text = words.slice(0, to + 1).map(w => w.text).join(' ').replace(/[.,;:]+$/u, '');
    push('hook', 0, to, text);
  }

  for (let i = 0; i < words.length; i++) {
    const raw = words[i].text;
    const token = strip(raw);
    const next = i + 1 < words.length ? strip(words[i + 1].text).toLowerCase() : '';

    if (DOMAIN.test(token)) { push('domain', i, i, token); continue; }

    // Price: 4,59 € | 4.59 eur | €4.59 | 4,59€
    const glued = token.match(/^(?:€|\$|£)?(\d+(?:[.,]\d+)?)(€|\$|£)?$/u);
    if (glued && (token.startsWith('€') || token.startsWith('$') || token.startsWith('£') || glued[2])) {
      push('price', i, i, `${glued[1].replace('.', ',')} ${glued[2] ?? token[0]}`); continue;
    }
    if (NUMBER.test(token) && CURRENCY.has(next)) {
      push('price', i, i + 1, `${token.replace('.', ',')} ${next === 'eur' || next === 'euro' || next === 'eiro' || next === 'евро' ? '€' : next.toUpperCase()}`); i++; continue;
    }

    // Address: "Lubānas iela 78" (name before) or "улица Ленина 5" (name after).
    if (STREET.test(token)) {
      const after1 = i + 1 < words.length ? strip(words[i + 1].text) : '';
      const after2 = i + 2 < words.length ? strip(words[i + 2].text) : '';
      if (NUMBER.test(after1) && i > 0) { push('address', i - 1, i + 1, `${strip(words[i - 1].text)} ${token} ${after1}`); i += 1; continue; }
      if (after1 && NUMBER.test(after2)) { push('address', i, i + 2, `${token} ${after1} ${after2}`); i += 2; continue; }
    }

    // Number with a unit: 45 W, 20 000 h, 12%, IP65.
    if (/^\d+(?:[.,]\d+)?(?:%|w|kw|v|k|mm|cm|lm)$/iu.test(token)) { push('stat', i, i, token.toUpperCase()); continue; }
    if (NUMBER.test(token) && UNIT.test(next)) { push('stat', i, i + 1, `${token} ${next.toUpperCase()}`); i++; continue; }
    if (/^ip\d{2}$/iu.test(token)) { push('stat', i, i, token.toUpperCase()); continue; }
  }
  return out;
}
