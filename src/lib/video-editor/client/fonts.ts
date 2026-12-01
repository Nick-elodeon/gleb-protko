/**
 * Browser side of the bundled brand fonts (no uploads): load a family into the page for the canvas and the pickers, and fetch its
 * font files as bytes for the animation sandbox (it has no network access of its own and must embed them for the MP4 export).
 */
import { BUNDLED_FONTS, bundledFont, type BundledFont } from "@/lib/content/editor/fonts-catalog";

const WEIGHTS = [400, 700] as const;
export const fontFileUrl = (f: BundledFont, w: 400 | 700) => `/api/content/editor/fonts/file?dir=${encodeURIComponent(f.dir)}&w=${w}`;

const pageLoaded = new Map<string, Promise<void>>();
/** The family is usable in the page (canvas and CSS) once this resolves. Never rejects: a missing file just falls back to the system font. */
export function loadBundledFace(family: string, weight: 400 | 700 = 400): Promise<void> {
  const f = bundledFont(family);
  if (!f || typeof document === "undefined" || !("fonts" in document)) return Promise.resolve();
  const id = `${f.family}:${weight}`;
  let p = pageLoaded.get(id);
  if (!p) {
    if ([...document.fonts].some((x) => `${x.family.replace(/["']/gu, "")}:${x.weight}` === `${f.family}:${weight}`)) p = Promise.resolve();
    else {
      const face = new FontFace(f.family, `url(${fontFileUrl(f, weight)})`, { weight: String(weight) });
      document.fonts.add(face);
      p = face.load().then(() => undefined, () => undefined);
    }
    pageLoaded.set(id, p);
  }
  return p;
}

export type FaceData = { family: string; weight: string; data: ArrayBuffer };
const bytes = new Map<string, Promise<ArrayBuffer | null>>();
/** The files of a bundled family for the sandbox (regular and bold). Unknown names give nothing: only bundled fonts are ever sent. */
export async function bundledFaceData(family: string): Promise<FaceData[]> {
  const f = bundledFont(family);
  if (!f) return [];
  const out = await Promise.all(WEIGHTS.map(async (w) => {
    const id = `${f.dir}:${w}`;
    let p = bytes.get(id);
    if (!p) { p = fetch(fontFileUrl(f, w)).then((r) => (r.ok ? r.arrayBuffer() : null), () => null); bytes.set(id, p); }
    const data = await p;
    return data ? { family: f.family, weight: String(w), data } : null;
  }));
  return out.filter((x): x is FaceData => Boolean(x));
}
export const isBundledFamily = (family: string) => BUNDLED_FONTS.some((f) => f.family === family);
