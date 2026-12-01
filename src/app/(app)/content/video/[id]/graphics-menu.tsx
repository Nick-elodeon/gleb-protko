"use client";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { toProject, type MontageDoc } from "@/lib/video-editor/doc";
import { addOverlay } from "@/lib/video-editor/engine";
import { ADDABLE_KINDS, KIND_HINT, KIND_LABEL, newPlaque, type AddableKind } from "@/lib/video-editor/plaques";
import type { Ed } from "./ed";

/** Adds a plaque of the kind at the playhead: the one flow behind «+ Добавить» on the «Вставки» tab and the timeline button. Returns its start (source seconds). */
export function addPlaqueAtPlayhead(ed: Pick<Ed, "t" | "proj" | "setProj">, kind: AddableKind): number {
  const o = newPlaque(kind, ed.t, ed.proj.duration);
  ed.setProj((p) => addOverlay(toProject(p), o) as MontageDoc);
  return o.start;
}

/**
 * «Добавить графику» under the timeline: the same kinds as «+ Добавить» on the «Вставки» tab, put at the playhead.
 * Afterwards the preview jumps just past the plaque's entrance (so it is visible at once) and the «Вставки» tab opens for its text.
 */
export function GraphicsMenu({ ed, onAdded }: { ed: Ed; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); box.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!ed.canWrite) return null;
  return (
    <div className="relative" ref={box}>
      <button type="button" className="btn-ghost min-h-[40px]" aria-haspopup="menu" aria-expanded={open} data-testid="add-graphic" title="Добавить плашку в том месте, где стоит указатель"
        onClick={() => setOpen((v) => !v)}><Icon name="plus" className="mr-1 inline h-4 w-4" />Добавить графику</button>
      {open && (
        <div role="menu" aria-label="Что добавить" className="absolute bottom-full left-0 z-20 mb-1 w-[260px] rounded-lg border border-line bg-white p-1 shadow-lg" data-testid="graphics-menu">
          {ADDABLE_KINDS.map((k, n) => (
            <button key={k} type="button" role="menuitem" autoFocus={n === 0} data-testid={`add-graphic-${k}`}
              className="flex min-h-[44px] w-full flex-col items-start justify-center rounded-md px-3 text-left hover:bg-stone-2 focus-visible:bg-stone-2"
              onClick={() => { setOpen(false); const at = addPlaqueAtPlayhead(ed, k); ed.seekSource(at + 0.4); onAdded(); }}>
              <span className="text-sm font-semibold">{KIND_LABEL[k]}</span><span className="text-xs text-muted">{KIND_HINT[k]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
