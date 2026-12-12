import type { IntentPart } from "@/lib/video-editor/intent";

/**
 * Class of one chip of the line «что будет сделано». Never struck through: «Нарезка лучших кусков» is a CHOSEN mode, not an «off» thing.
 * The two-state mode chip (целиком / нарезка) is always the active look; the others look active when on and muted (plain words «без плашек», no strike) when off.
 */
export function intentChipClass(x: Pick<IntentPart, "id" | "on">): string {
  const active = x.id === "whole" || x.on;
  return active ? "border-ink bg-stone text-ink" : "border-line bg-white text-muted";
}
