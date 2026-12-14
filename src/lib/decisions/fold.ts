/**
 * Round 7 (14.12): «Ждут вас» listed «Разобрать рекламу вручную» three times and «Сделать слайды карусели без ИИ» twice — and once more
 * under «Назначения». Identical rows of one group are ONE row with a count («×3»), and an assignment that names a task already listed
 * under «Ваши задачи» is folded into that task (one thing, one row). Pure: the feed (feed.ts) runs it, the tests run it.
 *
 * The number «Ждут вас» stays «the rows of the list» (round 2): a folded row counts once, its «×3» says how many are inside.
 */
import { feedGroupOf, type FeedGroup } from "./groups";

export type Foldable = {
  id: string; kind: string; title: string; body?: string; dueAt?: Date | null; overdue?: boolean;
  approval?: { kind: string } | null;
  /** How many identical rows this one stands for (absent = 1). */
  count?: number;
  /** The ids of the rows folded into this one (the first row keeps its own id). */
  folded?: string[];
};

/** Kinds that may be folded: work rows and notes. Approvals have their own «one card per object» (rank.ts), outbox rows go to different people. */
const FOLD_KINDS = new Set(["ai_step", "failure", "assignment", "mention", "info"]);
const ASSIGNMENT_KINDS = new Set(["assignment", "mention", "info"]);

/** The words of a title without case, quotes and end marks: «Сделать слайды карусели без ИИ.» = «сделать слайды карусели без ии». */
export const foldKey = (title: string): string => title.toLowerCase().replace(/[«»"“”'’.!?…:;,()\-–—\s]+/gu, " ").trim();

const groupOf = (i: Foldable): FeedGroup => feedGroupOf({ kind: i.kind, approvalKind: i.approval?.kind ?? null });

/** `same`: another row of the same thing (counts in «×N»); otherwise the note about a row already listed (an assignment of that task). */
function merge<T extends Foldable>(into: T, it: T, same = true): void {
  if (same) into.count = (into.count ?? 1) + (it.count ?? 1);
  into.folded = [...(into.folded ?? []), it.id, ...(it.folded ?? [])];
  if (it.overdue) into.overdue = true;
  if (it.dueAt && (!into.dueAt || it.dueAt.getTime() < into.dueAt.getTime())) into.dueAt = it.dueAt;
}

/** Folds the list in its order: the first row of a kind of thing stays where it was, the others join it. */
export function foldFeed<T extends Foldable>(items: readonly T[]): T[] {
  const out: T[] = [];
  const byKey = new Map<string, T>();
  // the tasks of «Ваши задачи» by their words: an assignment with the same words is that task
  const tasks = new Map<string, T>();
  for (const raw of items) {
    if (!FOLD_KINDS.has(raw.kind)) { out.push(raw); continue; }
    const it = { ...raw };
    const words = foldKey(it.title);
    if (!words) { out.push(it); continue; }
    const group = groupOf(it);
    if (ASSIGNMENT_KINDS.has(it.kind)) {
      const task = tasks.get(words);
      if (task) { merge(task, it, false); continue; }
    }
    const key = `${group}|${it.kind}|${words}`;
    const same = byKey.get(key);
    if (same) { merge(same, it); continue; }
    byKey.set(key, it);
    if (group === "tasks") tasks.set(words, it);
    out.push(it);
  }
  // an assignment listed BEFORE its task (the list is sorted by urgency) is folded the other way round
  return out.filter((it) => {
    if (!ASSIGNMENT_KINDS.has(it.kind)) return true;
    const task = tasks.get(foldKey(it.title));
    if (!task || task === it) return true;
    merge(task, it, false);
    return false;
  });
}
