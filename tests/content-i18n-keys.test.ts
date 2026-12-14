/**
 * Round 4: no raw message key may reach the «Контент» screens. Every string in `src/app/(app)/content/**` and
 * `src/components/content/**` that looks like a message key (`content.cw.src.edit`, also inside maps like
 * `{ ai: "content.cw.src.ai" }` that are passed to `t()` later) must exist in BOTH the ru and the lv dictionary;
 * a `t(\`prefix.${x}\`)` built key must have at least one key under its prefix.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
// @ts-expect-error: .mjs без типов
import { ROOT, SECTIONS, loadMessages } from "../scripts/i18n-lib.mjs";

const { ru, lv } = loadMessages() as { ru: Record<string, string>; lv: Record<string, string> };
const DIRS = ["src/app/(app)/content", "src/components/content"];

function* walk(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(e.name)) yield p;
  }
}

const sections = (SECTIONS as string[]).join("|");
const LITERAL = new RegExp(`["'\`]((?:${sections})\\.[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)+)["'\`]`, "g");
const BUILT = new RegExp(`\\bt\\(\\s*\`((?:${sections})\\.[A-Za-z0-9_.]*)\\$\\{`, "g");

function scan() {
  const literal = new Map<string, string>(), built = new Map<string, string>();
  for (const d of DIRS) for (const f of walk(path.join(ROOT, d))) {
    const src = fs.readFileSync(f, "utf8"), rel = path.relative(ROOT, f);
    for (const m of src.matchAll(LITERAL)) {
      const k = m[1]!;
      // file names and routes («content.json», «content.posts») are not keys: only a key-shaped word with 3+ parts or one used in t()
      if (/\.(json|tsx?|css|png|jpe?g|mp4)$/.test(k)) continue;
      if (!literal.has(k)) literal.set(k, rel);
    }
    for (const m of src.matchAll(BUILT)) if (!built.has(m[1]!)) built.set(m[1]!, rel);
  }
  return { literal, built };
}

describe("«Контент»: every message key used on the screens exists in ru and lv", () => {
  const { literal, built } = scan();
  it("finds the keys of the screens (the scan works)", () => {
    expect(literal.size).toBeGreaterThan(500);
    expect(literal.has("content.cw.src.edit")).toBe(true);
  });
  it("no literal key is missing in ru or lv", () => {
    const miss = [...literal].filter(([k]) => !(k in ru) || !(k in lv)).map(([k, f]) => `${k} (${f})${k in ru ? " — нет в lv" : " — нет в ru"}`);
    expect(miss).toEqual([]);
  });
  it("a built key t(`prefix.${x}`) has keys under its prefix in ru and lv", () => {
    const miss = [...built].filter(([p]) => !Object.keys(ru).some((k) => k.startsWith(p)) || !Object.keys(lv).some((k) => k.startsWith(p))).map(([p, f]) => `${p}… (${f})`);
    expect(miss).toEqual([]);
  });
});
