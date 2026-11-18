/**
 * HEIC / HEIF from an iPhone (13-critic P1-9, MARKETING-PLAN 4.3 п.6). The owner sends photos «как файл», so the original arrives as HEIC
 * (HEVC). The prebuilt `sharp` binaries do NOT decode HEVC («heif: Support for this compression format has not been built in: HEVC»),
 * so a plain `sharp(buf)` fails on most iPhone photos. We convert with a system decoder before sharp sees the bytes:
 *
 *   1. `heif-convert` (package `libheif-examples` + libde265, installed in the Docker image) — keeps EXIF (shooting date);
 *   2. ImageMagick `magick` / `convert` with a HEIC delegate (fallback; EXIF may be lost → the Telegram message date is used).
 *
 * No decoder or a failed conversion is NOT silent: the caller gets {@link HeicUnsupportedError} with a plain Russian hint
 * (the bot sends it to the chat, the panel shows it on the material).
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export class HeicUnsupportedError extends Error {
  readonly userMessage: string;
  constructor(message: string) {
    super(message);
    this.name = "HeicUnsupportedError";
    this.userMessage = message;
  }
}

export const HEIC_HINT = "Фото в формате HEIC не удалось обработать на сервере. Что можно сделать: на iPhone Настройки → Камера → Форматы → «Наиболее совместимые» "
  + "(новые снимки будут JPG), либо отправьте это фото в Telegram как обычное «фото», а не файлом.";

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "avif"]);

/** `ftyp` brand of an ISO-BMFF file, lower case, or null. */
export function isoBrand(buf: Buffer): string | null {
  if (buf.length < 12 || buf.subarray(4, 8).toString("latin1") !== "ftyp") return null;
  return buf.subarray(8, 12).toString("latin1").toLowerCase();
}

/** HEIC/HEIF by bytes (brand), by MIME or by file name. AVIF is HEIF too but sharp decodes it itself. */
export function looksLikeHeif(buf: Buffer, mime = "", name = ""): boolean {
  const b = isoBrand(buf);
  if (b) return HEIF_BRANDS.has(b) && b !== "avif";
  return /^image\/hei[cf]/i.test(mime) || /\.(heic|heif)$/i.test(name);
}

type Converter = { id: string; bin: string; args: (input: string, output: string) => string[] };
const CONVERTERS: Converter[] = [
  { id: "heif-convert", bin: "heif-convert", args: (i, o) => ["-q", "92", i, o] },
  // `heic:` forces the HEIC coder: ImageMagick never guesses the format of an untrusted file (no MVG/SVG/MSL delegates).
  { id: "magick", bin: "magick", args: (i, o) => [`heic:${i}`, "-auto-orient", "-quality", "92", `jpg:${o}`] },
  { id: "convert", bin: "convert", args: (i, o) => [`heic:${i}`, "-auto-orient", "-quality", "92", `jpg:${o}`] },
];

let override: Converter[] | null | undefined;
/** Tests: replace the list of converters (`[]` = none installed); `undefined` restores the default. */
export function setHeicConverters(list: { id: string; bin: string; args?: (i: string, o: string) => string[] }[] | undefined) {
  override = list ? list.map((c) => ({ args: (i: string, o: string) => [i, o], ...c })) : undefined;
}

function run(bin: string, args: string[]): Promise<{ code: number; stderr: string } | "missing"> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    p.stderr.on("data", (d) => { stderr += d; if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    p.on("error", (e) => resolve((e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : { code: 1, stderr: String(e) }));
    p.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

/** Which converters are installed (a quick `--version`/`-version` probe). For the health screen and the tests. */
export async function heicConverterAvailable(): Promise<string | null> {
  for (const c of override ?? CONVERTERS) {
    const r = await run(c.bin, c.bin === "heif-convert" ? ["--help"] : ["-version"]);
    if (r !== "missing") return c.id;
  }
  return null;
}

/**
 * HEIC bytes → JPEG bytes (EXIF kept when the decoder keeps it). Throws {@link HeicUnsupportedError} when nothing can decode it.
 * Works on a temporary directory; nothing is left behind.
 */
export async function convertHeicToJpeg(input: Buffer): Promise<Buffer> {
  // Only real ISO-BMFF HEIF bytes go to an external decoder (M1 review: a file merely NAMED .heic is not HEIC).
  const brand = isoBrand(input);
  if (!brand || !HEIF_BRANDS.has(brand)) throw new HeicUnsupportedError(`${HEIC_HINT} (Файл назван HEIC, но это не HEIC.)`);
  const dir = await mkdtemp(path.join(tmpdir(), "gp-heic-"));
  try {
    const src = path.join(dir, "in.heic");
    await writeFile(src, input);
    let tried = 0;
    for (const c of override ?? CONVERTERS) {
      const out = path.join(dir, `out-${c.id}.jpg`);
      const r = await run(c.bin, c.args(src, out));
      if (r === "missing") continue;
      tried++;
      if (r.code === 0) {
        const jpg = await readFile(out).catch(() => null);
        if (jpg && jpg.length > 100 && jpg[0] === 0xff && jpg[1] === 0xd8) return jpg;
      }
    }
    throw new HeicUnsupportedError(tried ? `${HEIC_HINT} (Сервер не смог открыть этот файл.)` : `${HEIC_HINT} (На сервере нет декодера HEIC.)`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
