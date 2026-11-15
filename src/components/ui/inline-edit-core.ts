/**
 * Логика «клик → поле → Enter/blur → Сохранено ✓» без React: проверяется юнит-тестом.
 * Состояния: idle → editing → saving → (idle + «saved») | (editing + error).
 */
export type InlinePhase = "idle" | "editing" | "saving";
export type InlineState = { phase: InlinePhase; draft: string; error: string | null; savedAt: number | null };
export type InlineOpts = {
  value: string;
  onSave: (next: string) => void | Promise<void>;
  validate?: (next: string) => string | null;
  /** «Пусто» допустимо? Если нет — пустая строка даёт ошибку. */
  required?: boolean;
  now?: () => number;
};

export function createInline(opts: InlineOpts, listener?: (s: InlineState) => void) {
  let state: InlineState = { phase: "idle", draft: opts.value, error: null, savedAt: null };
  const set = (p: Partial<InlineState>) => { state = { ...state, ...p }; listener?.(state); };
  const now = opts.now ?? Date.now;
  return {
    get state() { return state; },
    setValue(v: string) { opts.value = v; if (state.phase === "idle") set({ draft: v }); },
    start() { if (state.phase === "idle") set({ phase: "editing", draft: opts.value, error: null }); },
    change(v: string) { if (state.phase === "editing") set({ draft: v, error: null }); },
    /** Esc: вернуть как было, ничего не сохраняя. */
    cancel() { if (state.phase !== "saving") set({ phase: "idle", draft: opts.value, error: null }); },
    /** Enter или blur. Возвращает true, если значение сохранено или не изменилось. */
    async commit(): Promise<boolean> {
      if (state.phase !== "editing") return false;
      const next = state.draft.trim();
      if (next === opts.value.trim()) { set({ phase: "idle", draft: opts.value }); return true; }
      const err = (opts.required && next === "" ? "Поле не может быть пустым" : null) ?? opts.validate?.(next) ?? null;
      if (err) { set({ error: err }); return false; }
      set({ phase: "saving", error: null });
      try {
        await opts.onSave(next);
        opts.value = next;
        set({ phase: "idle", draft: next, savedAt: now() });
        return true;
      } catch (e) {
        // значение не теряем: поле остаётся открытым, под ним текст ошибки
        set({ phase: "editing", error: e instanceof Error && e.message ? e.message : "Не удалось сохранить. Попробуйте ещё раз" });
        return false;
      }
    },
  };
}
