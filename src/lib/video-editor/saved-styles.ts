/**
 * SA «Сохранить как стиль» / «Мои» (montage-editor.tsx `saveStyle`, `applySaved`): a named caption look kept in this browser —
 * the accent colour, the default look and the grouping — per business (the panel never mixes brands). The start screen offers them;
 * a new project takes the brand style with these three changed.
 */
import type { MontageStyle } from "@/lib/montage/types";
import { withAccent } from "@/lib/montage/styles";
import { GROUP_PRESETS } from "@/lib/montage/grouping";

export type SavedStyle = { name: string; business: "polar" | "homestory"; accent: string; look: string; group: string };
const KEY = "gp.montage.savedStyles.v1";

export function groupIdOf(style: Pick<MontageStyle, "group">): string {
  return Object.entries(GROUP_PRESETS).find(([, g]) => JSON.stringify(g) === JSON.stringify(style.group))?.[0] ?? "phrase";
}

export function readSavedStyles(storage: Pick<Storage, "getItem"> | null = local()): SavedStyle[] {
  try {
    const raw = JSON.parse(storage?.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((s): s is SavedStyle => !!s && typeof s.name === "string" && (s.business === "polar" || s.business === "homestory") && typeof s.accent === "string") : [];
  } catch { return []; }
}

/** Adds (or replaces by name within the business) a style; returns the new list. */
export function saveStyle(item: SavedStyle, storage: Pick<Storage, "getItem" | "setItem"> | null = local()): SavedStyle[] {
  const all = [...readSavedStyles(storage).filter((s) => !(s.name === item.name && s.business === item.business)), item].slice(-30);
  try { storage?.setItem(KEY, JSON.stringify(all)); } catch { /* storage off */ }
  return all;
}

/** The brand style with a saved style's accent, look and grouping. */
export function applySavedStyle(style: MontageStyle, s: Pick<SavedStyle, "accent" | "look" | "group">): MontageStyle {
  const next = withAccent(style, s.accent);
  return { ...next, ...(s.look in next.looks ? { defaultLook: s.look } : {}), ...(GROUP_PRESETS[s.group] ? { group: GROUP_PRESETS[s.group] } : {}) };
}

function local(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }
