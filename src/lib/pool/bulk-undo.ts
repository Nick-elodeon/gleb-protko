/** «Отменить» массового действия в «Материалах»: каждая карточка возвращается в своё прежнее состояние (в том числе «удержание» с причиной), а не в `inbox`. */
export type UndoCard = { state: string; holdReason: string | null };
export function restorePatch(c: UndoCard): Record<string, unknown> {
  return c.state === "hold" ? { state: "hold", holdReason: c.holdReason ?? "owner" } : { state: c.state };
}
