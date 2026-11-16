import { readFile } from "node:fs/promises";
import path from "node:path";
import { route } from "@/lib/http";
import { HttpError, requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { BUNDLED_FONTS, bundledFile } from "@/lib/content/editor/fonts-catalog";
import { brandFontBytes } from "@/lib/content/editor/font-store";
import { Biz } from "@/lib/content/editor/guard";

const MIME = { ttf: "font/ttf", otf: "font/otf", woff: "font/woff" } as const;

/** GET ?dir=Inter&w=400|700 — a free font of the app; or ?brand=<id>&business= — the brand's own font (session + business). */
export const GET = route(async (req: Request) => {
  const q = new URL(req.url).searchParams;
  const s = await requireSession("staff");
  const dir = q.get("dir");
  if (dir) {
    const f = BUNDLED_FONTS.find((x) => x.dir === dir);
    if (!f) throw new HttpError(404, "Нет такого шрифта");
    const data = await readFile(path.resolve(process.cwd(), "assets/fonts/free", f.dir, bundledFile(f, q.get("w") === "700" ? 700 : 400)));
    return new Response(new Uint8Array(data), { headers: { "content-type": MIME.ttf, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
  }
  const business = Biz.parse(q.get("business"));
  if (!can(s, "content.write", { business })) throw new HttpError(403, "Недостаточно прав для этого бизнеса");
  const r = await brandFontBytes(String(q.get("brand")), business);
  if (!r) throw new HttpError(404, "Шрифт не найден");
  return new Response(new Uint8Array(r.data), { headers: { "content-type": MIME[r.format], "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
});
