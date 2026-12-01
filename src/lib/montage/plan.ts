import type { Entity } from './detect';
import { detectEntities } from './detect';
import { DEFAULT_POS } from './plan-schema';
import type { MontageStyle, Overlay, OverlayKind, Word } from './types';

const DEFAULT_HOLD: Record<OverlayKind, number> = { hook: 2.6, price: 2.4, stat: 2.2, endcard: 3.2, scene: 4, iconlabel: 2.4, list: 4 };

/** Turn detected entities into overlays according to the style's rule table. Pure and deterministic. */
export function planOverlays(words: Word[], style: MontageStyle, duration: number, entities = detectEntities(words)): Overlay[] {
  const ruleFor = (kind: string) => style.rules.find(r => r.entity === kind);
  const made: Overlay[] = [];
  let n = 0;
  const add = (kind: OverlayKind, e: Entity, text: string, sub: string | undefined, rule: string, hold?: number) => {
    const length = hold ?? DEFAULT_HOLD[kind];
    const start = Math.max(0, e.start - 0.05);
    made.push({
      id: `o${n++}`, kind, start, end: Math.min(duration, start + length),
      ...DEFAULT_POS[kind], text, sub,
      source: { rule, wordFrom: e.from, wordTo: e.to },
    });
  };

  const byKind = (k: Entity['kind']) => entities.filter(e => e.kind === k);
  const hook = byKind('hook')[0];
  const hookRule = ruleFor('hook');
  if (hook && hookRule && hookRule.overlay !== 'none') add('hook', hook, hook.text.toUpperCase(), undefined, 'hook', hookRule.hold);

  // Closing card: address and/or domain mentioned in the last third.
  const tail = duration * 0.6;
  const address = byKind('address').filter(e => e.start >= tail).at(-1) ?? byKind('address').at(-1);
  const domain = byKind('domain').filter(e => e.start >= tail).at(-1) ?? byKind('domain').at(-1);
  const closing = ruleFor('address+domain') ?? ruleFor('address') ?? ruleFor('domain');
  // owner, 29.11: no automatic closing card at the end; only when a style explicitly asks for it via a non-endcard overlay
  if (closing && closing.overlay !== 'none' && closing.overlay !== 'endcard' && (address || domain)) {
    const anchor = (address && domain ? (address.start <= domain.start ? address : domain) : (address ?? domain))!;
    add('endcard', anchor, address?.text ?? domain!.text, address && domain ? domain.text.toUpperCase() : undefined, 'address+domain', closing.hold);
  }

  const priceRule = ruleFor('price');
  if (priceRule && priceRule.overlay !== 'none') for (const e of byKind('price')) add(priceRule.overlay, e, e.text, undefined, 'price', priceRule.hold);
  const statRule = ruleFor('stat');
  if (statRule && statRule.overlay !== 'none') for (const e of byKind('stat')) add(statRule.overlay, e, e.text, undefined, 'stat', statRule.hold);

  // Density control: hook and closing card are always kept; others obey min gap and per-minute cap.
  made.sort((a, b) => a.start - b.start);
  const kept: Overlay[] = [];
  const cap = Math.max(1, Math.ceil((duration / 60) * style.maxPerMinute));
  let optional = 0;
  for (const o of made) {
    if (o.kind === 'hook' || o.kind === 'endcard') { kept.push(o); continue; }
    const last = kept.filter(k => k.kind !== 'hook' && k.kind !== 'endcard').at(-1);
    if (last && o.start < last.end + style.minGap) continue;
    if (kept.some(k => k.kind === 'endcard' && o.start < k.end && o.end > k.start)) continue;
    if (optional >= cap) continue;
    optional++;
    kept.push(o);
  }
  // Prevent a stat/price from sitting under the hook at the very start.
  const hookOv = kept.find(k => k.kind === 'hook');
  return kept.filter(o => o === hookOv || !hookOv || o.kind === 'endcard' || o.start >= hookOv.end - 0.2)
    .sort((a, b) => a.start - b.start).map((o, i) => ({ ...o, id: `o${i}` }));
}

/** Words that should be emphasised in captions (numbers and style glossary terms). */
export function markEmphasis(words: Word[], style: MontageStyle): Word[] {
  const terms = style.emphasis.terms.map(t => t.toLowerCase());
  return words.map(w => {
    const t = w.text.replace(/[.,;:!?…"'«»]/gu, '').toLowerCase();
    const emph = (style.emphasis.numbers && /\d/u.test(t)) || terms.includes(t);
    if (w.emphasisSet) return w;
    return emph === !!w.emphasis ? w : { ...w, emphasis: emph };
  });
}
