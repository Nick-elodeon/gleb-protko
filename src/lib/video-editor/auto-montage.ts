/**
 * The automatic montage a project still owes (07.12): «Ролик из материалов» stores the owner's request, the director's genre and the
 * frames consent in `doc.autoMontage`; the editor runs it the first time the project opens — whatever link opened it — and only once
 * per project on this browser (a reload while the paid run is going must not pay twice). Browser-safe, pure apart from localStorage.
 */
import type { MontageDoc } from "./doc";

const KEY = (projectId: string) => `gp.autoMontage.${projectId}`;

/** The pending request, or null: none stored, the project already has a plan, the person cannot edit, or this browser started it. */
export function pendingAutoMontage(doc: Pick<MontageDoc, "autoMontage" | "claude">, projectId: string, canWrite: boolean, storage: Pick<Storage, "getItem"> | null = safeStorage()): NonNullable<MontageDoc["autoMontage"]> | null {
  const a = doc.autoMontage;
  if (!a || doc.claude || !canWrite) return null;
  try { if (storage?.getItem(KEY(projectId)) === a.at) return null; } catch { /* storage off: run */ }
  return a;
}

export function markAutoMontageStarted(projectId: string, at: string | undefined, storage: Pick<Storage, "setItem"> | null = safeStorage()) {
  if (!at) return;
  try { storage?.setItem(KEY(projectId), at); } catch { /* storage off */ }
}

function safeStorage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}
