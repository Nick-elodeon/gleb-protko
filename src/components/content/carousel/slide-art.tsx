"use client";
/**
 * One slide layout drawn in the browser (SA carousel-template-gallery `Preview` / carousel-unique-hero `DnaArt`): the SAME `layoutToSvg`
 * the exporter uses, ids scoped so many previews share a page, drawn only once the tile scrolls near the viewport. A photo slide
 * gets SA's neutral photo stand-in (or the carousel's own picture) behind it, with the layout's crop and colour grade.
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { layoutToSvg, photoGradeCss, canvasOf, type SlideLayout } from "@/lib/content-core/carousel-layout";

/** SA `scopeSvg`: unique ids inside one inline <svg> and a responsive size instead of fixed width/height attributes. */
export function scopeSvg(svg: string, scope: string): string {
  const safe = scope.replace(/[^a-z0-9-]/giu, "");
  const ids = [...new Set([...svg.matchAll(/\bid="([^"]+)"/gu)].map((m) => m[1]!))];
  let out = svg;
  for (const id of ids) out = out.split(`id="${id}"`).join(`id="${safe}-${id}"`).split(`url(#${id})`).join(`url(#${safe}-${id})`).split(`href="#${id}"`).join(`href="#${safe}-${id}"`);
  return out.replace(/^<svg ([^>]*?) width="\d+" height="\d+"/u, '<svg $1 preserveAspectRatio="xMidYMid slice" focusable="false" style="width:100%;height:100%;display:block"');
}

const STAND_IN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 675" preserveAspectRatio="xMidYMid slice"><defs>
<linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#EFE6D8"/><stop offset="1" stop-color="#CDB89A"/></linearGradient>
<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#A9825A"/><stop offset="1" stop-color="#6F5033"/></linearGradient>
<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#B8DCEF"/><stop offset="1" stop-color="#F4EFE3"/></linearGradient>
<radialGradient id="g" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#FFF3CE" stop-opacity=".95"/><stop offset=".5" stop-color="#FFE29A" stop-opacity=".4"/><stop offset="1" stop-color="#FFC857" stop-opacity="0"/></radialGradient>
<radialGradient id="v" cx=".5" cy=".45" r=".75"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".28"/></radialGradient>
<filter id="b" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="2.4"/></filter></defs>
<g filter="url(#b)"><rect width="540" height="675" fill="url(#w)"/><rect x="40" y="70" width="170" height="270" fill="#fff"/><rect x="48" y="78" width="154" height="254" fill="url(#s)"/><rect x="123" y="78" width="4" height="254" fill="#fff"/><rect x="48" y="200" width="154" height="4" fill="#fff"/>
<rect y="440" width="540" height="235" fill="url(#f)"/><rect x="290" y="330" width="190" height="14" rx="5" fill="#6B5B4B"/><rect x="305" y="344" width="160" height="120" rx="9" fill="#8C7A66"/>
<rect x="372" y="60" width="5" height="165" fill="#2B2B2B"/><path d="M325 225 L425 225 L400 262 L350 262 Z" fill="#2B2B2B"/><circle cx="375" cy="290" r="150" fill="url(#g)"/><ellipse cx="375" cy="268" rx="30" ry="11" fill="#FFFBE6"/>
<ellipse cx="150" cy="505" rx="130" ry="23" fill="#000" opacity=".16"/><circle cx="150" cy="430" r="55" fill="#7CA982"/><circle cx="120" cy="400" r="39" fill="#8FBF96"/><circle cx="185" cy="395" r="35" fill="#6E9B75"/><rect x="131" y="465" width="38" height="43" rx="5" fill="#C46A3C"/></g>
<rect width="540" height="675" fill="url(#v)"/></svg>`;

/** SA `standInBackground`: a softly lit, blurred room drawn as an inline SVG (neutral, no network, the same for every brand). */
export const standInBackground = () => `#CDB89A url("data:image/svg+xml,${encodeURIComponent(STAND_IN_SVG)}") center / cover no-repeat`;

export type ArtProps = {
  layout: SlideLayout | undefined; photo: boolean; scope: string;
  /** The brand logo: layout key (dashless asset id) → URL. */
  logo?: { key: string | null; url: string | null };
  /** The carousel's own picture instead of the stand-in. */
  photoUrl?: string | null;
  className?: string;
};

export const SlideArt = memo(function SlideArt({ layout, photo, scope, logo, photoUrl, className }: ArtProps) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = host.current;
    if (visible || !el) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); } }, { rootMargin: "240px" });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  const svg = useMemo(() => {
    if (!visible || !layout) return null;
    try {
      const images = (id: string) => (logo?.key && logo.url && id === logo.key ? { href: logo.url } : undefined);
      return scopeSvg(layoutToSvg(layout, undefined, images), scope);
    } catch { return null; }
  }, [visible, layout, scope, logo?.key, logo?.url]);
  const size = layout ? canvasOf(layout) : { width: 1080, height: 1350 };
  const bg = layout?.background;
  const origin = bg ? `${Math.round(bg.focusX * 100)}% ${Math.round(bg.focusY * 100)}%` : "50% 50%";
  return (
    <div ref={host} aria-hidden className={`relative w-full overflow-hidden rounded-lg bg-stone-2 ${className ?? ""}`} style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      {photo && (
        <div className="absolute inset-0" style={{ background: photoUrl ? `#CDB89A url("${photoUrl}") ${origin} / cover no-repeat` : standInBackground(), transform: bg && bg.zoom > 1 ? `scale(${bg.zoom})` : undefined, transformOrigin: origin, filter: photoGradeCss(bg?.grade, bg?.gradeTint) }} />
      )}
      {svg ? <div className="absolute inset-0" dangerouslySetInnerHTML={{ __html: svg }} /> : <span className="absolute inset-0 animate-pulse bg-stone-2" />}
    </div>
  );
});
