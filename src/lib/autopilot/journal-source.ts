/** Client-safe labels of the journal (no server imports: used by "use client" components). */
export type JournalSource = "ai" | "rule" | "human";
export const SOURCE_WORD: Record<JournalSource, string> = { ai: "ИИ", rule: "Правило", human: "Вы" };
