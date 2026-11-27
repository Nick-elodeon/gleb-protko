import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { checkSvgLogo, isSvgBuffer, rasterizeLogo } from "@/lib/svg-logo";
import { brandProblems } from "@/lib/video-editor/claude-montage";

const svg = (body: string, attrs = 'viewBox="0 0 120 40"') => Buffer.from(`<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`);
const LOGO = svg('<rect width="120" height="40" fill="#3D6B52"/><path d="M10 10h20v20H10z" fill="#fff"/>');

describe("SVG-логотип бренда", () => {
  it("простой SVG принимается, размеры из viewBox", () => {
    const c = checkSvgLogo(LOGO);
    expect(c.ok).toBe(true);
    if (c.ok) expect(c.width / c.height).toBeCloseTo(3);
    expect(isSvgBuffer(LOGO)).toBe(true);
    expect(isSvgBuffer(Buffer.from("\x89PNG...."))).toBe(false);
  });

  it("опасный или неотрисуемый SVG отклоняется с причиной", () => {
    const bad = [
      svg('<script>alert(1)</script>'),
      svg('<rect width="10" height="10" onload="alert(1)"/>'),
      svg('<foreignObject><div/></foreignObject>'),
      svg('<image href="https://evil.example/x.png" width="10" height="10"/>'),
      svg('<use xlink:href="/api/settings#x"/>'),
      svg('<style>@import url(https://x.example/a.css);</style>'),
      svg('<rect width="10" height="10" style="fill:url(https://x.example/p)"/>'),
      svg('<a href="javascript:alert(1)"><rect width="9" height="9"/></a>'),
      Buffer.from('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>'),
      svg('<text x="0" y="20">HomeStory</text>'),
      Buffer.from("<svg>не закрыт"),
    ];
    for (const b of bad) expect(checkSvgLogo(b).ok, b.toString().slice(0, 80)).toBe(false);
  });

  it("встроенная картинка data: и ссылки внутри файла разрешены", () => {
    expect(checkSvgLogo(svg('<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient></defs><rect width="120" height="40" fill="url(#g)"/>')).ok).toBe(true);
  });

  it("SVG рисуется на нужный размер, а не на 72 dpi", async () => {
    const png = await rasterizeLogo(LOGO, 600, 600);
    const m = await sharp(png).metadata();
    expect(m.width).toBe(600);
    expect(m.height).toBe(200);
  });
});

describe("монтаж Claude: бренд-кит", () => {
  const brand = { palette: { surface: "#F3EFE7", accent: "#3D6B52", ink: "#1F2A24" }, fonts: { heading: "Playfair Display", body: "Manrope" }, logo: "data:image/png;base64,AA" };
  const anim = (name: string, code: string, props: Record<string, unknown> = {}) => ({ name, code, props });

  it("чужие цвета и шрифты находятся, свои и чёрно-белые — нет", () => {
    const issues = brandProblems({ animations: [
      anim("hook", 'function C({item}){return <div style={{color:"#FAB712",background:"#fff",fontFamily:"Oswald"}}/>}'),
      anim("fact", 'function C({item}){const b=item.brand;return <div style={{color:b.palette.accent,borderColor:"#3d6b52",fontFamily:"Manrope"}}/>}', { color: "#123456" }),
      anim("cta", "function C({item}){return <img src={item.brand.logo}/>}"),
    ] } as never, brand);
    expect(issues.map((i) => i.name)).toEqual(["hook", "fact"]);
    expect(issues[0].problems.join(" ")).toMatch(/#FAB712.*/u);
    expect(issues[0].problems.join(" ")).toMatch(/Oswald/u);
    expect(issues[1].problems.join(" ")).toMatch(/#123456/u);
  });

  it("логотип в бренд-ките есть, а в анимациях не показан — замечание к последней", () => {
    const issues = brandProblems({ animations: [anim("a", "function C(){return null}"), anim("b", "function C(){return null}")] } as never, brand);
    expect(issues).toEqual([{ name: "b", problems: [expect.stringMatching(/логотип/u)] }]);
    expect(brandProblems({ animations: [anim("a", "function C(){return null}")] } as never, { ...brand, logo: null })).toEqual([]);
  });
});
