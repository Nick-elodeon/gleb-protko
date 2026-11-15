/** Ключ активной вкладки из `?tab=` (неизвестный → первая). */
export function pickTab<K extends string>(raw: string | undefined, keys: readonly K[]): K {
  return (keys as readonly string[]).includes(raw ?? "") ? (raw as K) : keys[0];
}
