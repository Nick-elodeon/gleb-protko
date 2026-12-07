/**
 * A calm, stable hue (0-359) per brand slug: the same slug is the same colour on every screen.
 * Moved here from library-tools.tsx (same formula); the old copy and the old plan calendar are gone.
 */
export function brandHue(slug: string): number {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}
