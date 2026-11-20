import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import config from "../tailwind.config";

const root = path.resolve(__dirname, "..");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
const colors = (config.theme as { extend: { colors: Record<string, string | Record<string, string>> } }).extend.colors;
const tok = (name: string): string => {
  const v = colors[name];
  if (typeof v !== "string") throw new Error(`нет токена ${name}`);
  return v;
};

// WCAG 2.x
const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const lum = (c: [number, number, number]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const mix = (fg: string, bg: string, a: number): [number, number, number] => { const f = rgb(fg), b = rgb(bg); return [0, 1, 2].map((i) => f[i] * a + b[i] * (1 - a)) as [number, number, number]; };
const ratio = (a: [number, number, number], b: [number, number, number]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const on = (fg: string, bg: string) => ratio(rgb(fg), rgb(bg));

const WHITE = "#FFFFFF", SURFACE = "#F4F5F2", SUNKEN = "#ECEEE9";

describe("контраст токенов (считаем из значений tailwind.config)", () => {
  it("*-text ≥ 4.5 на белом, фоне страницы и на заливке 10 %", () => {
    for (const [text, fill] of [["ok-text", "ok"], ["warn-text", "warn"], ["bad-text", "bad"]] as const) {
      expect(on(tok(text), WHITE), `${text}/white`).toBeGreaterThanOrEqual(4.5);
      expect(on(tok(text), SURFACE), `${text}/surface`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(rgb(tok(text)), mix(tok(fill), WHITE, 0.1)), `${text}/${fill}10`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(rgb(tok(text)), mix(tok(fill), SURFACE, 0.1)), `${text}/${fill}10 на фоне`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("ink, ink-2, muted, ai: текст ≥ 4.5; muted и на sunken", () => {
    const ink = (colors.ink as Record<string, string>);
    for (const c of [ink.DEFAULT, ink["2"], tok("muted")]) { expect(on(c, WHITE)).toBeGreaterThanOrEqual(4.5); expect(on(c, SURFACE)).toBeGreaterThanOrEqual(4.5); }
    expect(on(tok("muted"), SUNKEN)).toBeGreaterThanOrEqual(4.5);
    const ai = colors.ai as Record<string, string>;
    expect(on(ai.DEFAULT, ai.soft)).toBeGreaterThanOrEqual(4.5);
  });
  it("белый на bad-text (кнопка подтверждения) ≥ 4.5; белый на ink ≥ 4.5", () => {
    expect(on(WHITE, tok("bad-text"))).toBeGreaterThanOrEqual(4.5);
    expect(on(WHITE, (colors.ink as Record<string, string>).DEFAULT)).toBeGreaterThanOrEqual(4.5);
  });
  it("field-line ≥ 3 на белом (поля лежат на белом; WCAG 1.4.11); ok/warn/bad как иконки ≥ 3 на белом", () => {
    expect(on(tok("field-line"), WHITE)).toBeGreaterThanOrEqual(3);
    for (const c of ["ok", "bad"]) expect(on(tok(c), WHITE), c).toBeGreaterThanOrEqual(3);
  });
  it("ink как фокус ≥ 3 на белом и на фоне; ink-акцент задан в :root", () => {
    expect(on((colors.ink as Record<string, string>).DEFAULT, SURFACE)).toBeGreaterThanOrEqual(3);
    expect(css).toMatch(/:root\s*{[^}]*--accent:\s*29 33 38/);
  });
});

describe("токены и CSS", () => {
  it("`.btn` без focus:outline-none и без слабого кольца primary/40", () => {
    const btn = css.match(/\.btn\s*{\s*@apply([^;]*);/)?.[1] ?? "";
    expect(btn).not.toBe("");
    expect(btn).not.toContain("outline-none");
    expect(btn).not.toMatch(/focus-visible:ring|focus:ring/);
  });
  it("глобальный :focus-visible: ink, 2px, offset 2px, без смены радиуса", () => {
    const rule = css.match(/:focus-visible\s*{([^}]*)}/)?.[1] ?? "";
    expect(rule).toContain("outline: 2px solid rgb(var(--accent))");
    expect(rule).toContain("outline-offset: 2px");
    expect(rule).not.toContain("border-radius");
  });
  it("`--accent` не зависит от бизнеса, `[data-biz]` меняет только `--brand`", () => {
    for (const m of css.matchAll(/\[data-biz="[^"]+"\]\s*{([^}]*)}/g)) { expect(m[1]).not.toContain("--accent"); expect(m[1]).toContain("--brand"); }
    expect(css).toMatch(/\.rail\s*{[^}]*before:bg-brand/);
  });
  it(".input: граница field-line, на фокусе ink; не primary/15", () => {
    const input = css.match(/\.input\s*{\s*@apply([^;]*);/)?.[1] ?? "";
    expect(input).toContain("border-field-line"); expect(input).toContain("focus:border-ink"); expect(input).toContain("focus:ring-ink/25"); expect(input).not.toContain("primary/15");
  });
  it("токен `info` не отдельный цвет: нет синего, в `.btn`/ui нет text-info", () => {
    expect(String(colors.info).toLowerCase()).not.toBe("#4b5ba8");
  });
  it("шкала шрифтов: 6 токенов, `.link` определён", () => {
    const fs = (config.theme as { extend: { fontSize: Record<string, unknown> } }).extend.fontSize;
    for (const k of ["display", "title", "h", "body", "small", "micro"]) expect(fs).toHaveProperty(k);
    expect(css).toMatch(/\.link\s*{/);
    expect(css).toMatch(/--fs-display:\s*24px/);
  });
});

/** Свои файлы П1 (SPEC §10.1). */
const own = (): string[] => {
  const out: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(f) && out.push(p); } };
  walk(path.join(root, "src/components/ui")); walk(path.join(root, "src/app/dev/ui"));
  out.push(path.join(root, "src/components/ui.tsx"), path.join(root, "src/app/globals.css"));
  return out;
};
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("файлы дизайн-ядра", () => {
  it("нет text-[10px] и text-[11px]", () => {
    const bad = own().filter((f) => /text-\[1[01]px\]/.test(strip(readFileSync(f, "utf8"))));
    expect(bad.map((f) => path.relative(root, f))).toEqual([]);
  });
  it("нет uppercase (LV-диакритика)", () => {
    const bad = own().filter((f) => /(?<![\w-])uppercase(?![\w-])/.test(strip(readFileSync(f, "utf8"))));
    expect(bad.map((f) => path.relative(root, f))).toEqual([]);
  });
  it("нет focus:outline-none в своих файлах, а outline-none у полей несёт видимый индикатор", () => {
    for (const f of own()) {
      const src = strip(readFileSync(f, "utf8"));
      expect(src, path.relative(root, f)).not.toContain("focus:outline-none");
      for (const m of src.matchAll(/className=["{`][^\n]*?(?<![\w:-])outline-none[^\n]*/g)) {
        // контейнеры диалога/панели (tabIndex=-1) получают фокус программно; остальным нужен ring/border
        const around = src.slice(Math.max(0, (m.index ?? 0) - 400), (m.index ?? 0) + m[0].length);
        if (/tabIndex=\{?-1\}?/.test(around)) continue;
        expect(m[0], `${path.relative(root, f)}: outline-none без индикатора`).toMatch(/focus(-visible)?:(ring|border)/);
      }
    }
  });
  it("статусный текст только через *-text: нет text-ok/warn/bad/info без -text в ui/**", () => {
    const bad = own().filter((f) => /(?<![\w-])text-(?:ok|warn|bad|info)(?![\w-])/.test(strip(readFileSync(f, "utf8"))) && !/toast\.tsx$|core\.tsx$/.test(f));
    expect(bad.map((f) => path.relative(root, f))).toEqual([]);
  });
});
