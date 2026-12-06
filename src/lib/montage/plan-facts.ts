import type { MontagePlan } from './plan-schema';

/** Numbers as written in speech or copy, with ',' and '.' treated alike so "4,59" matches "4.59". */
export function numbersIn(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)?/gu) ?? []).map(n => n.replace(',', '.'));
}

/**
 * A planner may reword a headline but must not invent facts: every number it puts on screen has to come
 * from the speech or from the user's own description. Returns the offending numbers (empty = fine).
 */
export function unsupportedNumbers(plan: MontagePlan, sourceText: string): string[] {
  const allowed = new Set(numbersIn(sourceText));
  const bad = new Set<string>();
  for (const o of plan.overlays) for (const field of [o.text, o.tag, o.sub, o.chip]) {
    for (const n of numbersIn(field ?? '')) if (!allowed.has(n)) bad.add(n);
  }
  return [...bad];
}

/** price and stat plaques exist to show a number; a headline without one is the wrong template. */
export function numberlessPlaques(plan: MontagePlan): string[] {
  return plan.overlays.filter(o => (o.kind === 'price' || o.kind === 'stat') && !/\d/u.test(o.text)).map(o => `${o.kind} "${o.text.replace(/\n/gu, ' ')}"`);
}

// ---- MG4: the same rule for a V2 plan's animations (they carry their texts in `props`, not in `overlays`). ----
type AnimationLike = { name: string; props?: Record<string, unknown> };

/** Spelled-out small numbers (ru, en, lv): a plaque may show "3" when the speech says "три". */
const SPELLED: Record<string, string> = {
  ноль: '0', один: '1', одна: '1', одно: '1', два: '2', две: '2', три: '3', четыре: '4', пять: '5', шесть: '6', семь: '7', восемь: '8', девять: '9', десять: '10', одиннадцать: '11', двенадцать: '12',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12',
  nulle: '0', viens: '1', divi: '2', trīs: '3', četri: '4', pieci: '5', seši: '6', septiņi: '7', astoņi: '8', deviņi: '9', desmit: '10', vienpadsmit: '11', divpadsmit: '12',
};

/** Numbers heard in the speech or written in the request: digits plus spelled-out small numbers. */
export function sourceNumbers(sourceText: string): Set<string> {
  const out = new Set(numbersIn(sourceText));
  for (const word of sourceText.toLowerCase().match(/[\p{L}]+/gu) ?? []) if (SPELLED[word]) out.add(SPELLED[word]);
  return out;
}

/** Text a plaque shows: the string props that carry words or numbers (not colours, urls or ids). */
export function animationTexts(a: AnimationLike): string[] {
  const out: string[] = [];
  const walk = (value: unknown, depth: number) => {
    if (typeof value === 'string') {
      const text = value.trim();
      if (text && !/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|https?:|data:|var\()/iu.test(text) && /[\p{L}\d]/u.test(text)) out.push(text);
    } else if (depth < 3 && Array.isArray(value)) value.slice(0, 20).forEach(item => walk(item, depth + 1));
    else if (depth < 3 && value && typeof value === 'object') Object.values(value).slice(0, 30).forEach(item => walk(item, depth + 1));
  };
  walk(a.props ?? {}, 0);
  return out;
}

/** "3/5", "2 из 5", "ШАГ 2", "№3": a counter that numbers the plaques, not a fact claimed about the business. */
const COUNTER = /^(?:(?:шаг|step|solis|nr\.?|№|#)\s*)?\d{1,2}(?:\s*(?:\/|из|of|no)\s*\d{1,2})?$/iu;

/** Plaques whose numbers are not in the speech or the request (a counter or a step number does not count). Empty = fine. */
export function unsupportedAnimationNumbers(plan: { animations: AnimationLike[] }, sourceText: string): { name: string; numbers: string[] }[] {
  const allowed = sourceNumbers(sourceText);
  const out: { name: string; numbers: string[] }[] = [];
  for (const a of plan.animations) {
    const bad = new Set<string>();
    for (const text of animationTexts(a)) {
      if (COUNTER.test(text)) continue;
      for (const n of numbersIn(text)) if (!allowed.has(n)) bad.add(n);
    }
    if (bad.size) out.push({ name: a.name, numbers: [...bad] });
  }
  return out;
}

/** True when any plaque shows a number at all (counters aside): the «proven numbers» term applies only then. */
export function animationsShowNumbers(plan: { animations: AnimationLike[] }): boolean {
  return plan.animations.some(a => animationTexts(a).some(text => !COUNTER.test(text) && /\d/u.test(text)));
}
