/* eslint-disable @next/next/no-img-element */
import type { ReactNode } from "react";
import type { BrandColors } from "@/lib/db/schema";

/**
 * Brand templates rendered with Satori → SVG → resvg → JPEG.
 * Each template declares its canvas, which fields the AI must fill (with hard
 * character limits) and whether it needs a photo. Limits are enforced again
 * at render time so a long AI answer can never break a layout.
 */

export type FieldSpec = { key: string; label: string; max: number; required?: boolean; multiline?: boolean };
export type TemplateKind = "story" | "post" | "slide" | "reel_cover" | "reel_endcard";

export type TemplateCtx = {
  colors: BrandColors;
  brandName: string;
  handle: string;
  address: string;
  /** data: URI of the frame photo, already resized to the canvas. */
  photo?: string | null;
  /** data: URI of the logo (optional). */
  logo?: string | null;
  fields: Record<string, string>;
  lang?: "lv" | "ru" | "en";
  index?: number; // slide number (1-based)
  total?: number;
  /** reel_cover: where the title stands so it does not cover the face (picked from the frame) */
  layout?: "top" | "middle" | "bottom";
};

export type TemplateDef = {
  id: string;
  kind: TemplateKind;
  title: string;
  description: string;
  width: number;
  height: number;
  photo: "required" | "optional" | "none";
  fields: FieldSpec[];
  render: (c: TemplateCtx) => ReactNode;
};

export const STORY = { width: 1080, height: 1920 };
export const FEED = { width: 1080, height: 1350 };

// ---------------------------------------------------------------- helpers

/** Fonts have no emoji/arrow glyphs — strip pictographs, map arrows to plain text. */
export function cleanGlyphs(text: string): string {
  return text
    .replace(/[\u2190-\u21FF]/g, "—")
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, "")
    .replace(/[ \t]{2,}/g, " ");
}

export function clip(text: string | undefined, max: number): string {
  const t = cleanGlyphs(text ?? "").replace(/\s+\n/g, "\n").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[,.;:–-]+$/, "") + "…";
}

const f = (c: TemplateCtx, key: string, max: number) => clip(c.fields[key], max);

function Wordmark({ c, size = 30, color }: { c: TemplateCtx; size?: number; color?: string }) {
  if (c.logo) return <img src={c.logo} height={size * 2.2} style={{ objectFit: "contain" }} alt="" />;
  const col = color ?? c.colors.ice;
  // the snowflake wordmark is Polar's own; any other brand without a logo gets just its name
  if (!/polar/iu.test(c.brandName)) {
    return <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: size, color: col, letterSpacing: size * 0.04 }}>{c.brandName.toUpperCase()}</div>;
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: size * 0.45 }}>
      <Flake size={size * 1.25} color={col} />
      <div style={{ display: "flex", flexDirection: "column", lineHeight: 1 }}>
        <div style={{ fontFamily: "Unbounded", fontSize: size, color: col, letterSpacing: size * 0.08 }}>POLAR</div>
        <div style={{ fontFamily: "Manrope", fontWeight: 700, fontSize: size * 0.42, color: col, letterSpacing: size * 0.18, marginTop: size * 0.2 }}>
          RECOVERY CLUB
        </div>
      </div>
    </div>
  );
}

function Flake({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48">
      <g stroke={color} strokeWidth="3.2" strokeLinecap="round" fill="none">
        <line x1="24" y1="4" x2="24" y2="44" />
        <line x1="6.7" y1="14" x2="41.3" y2="34" />
        <line x1="6.7" y1="34" x2="41.3" y2="14" />
        <polyline points="18,8 24,13 30,8" />
        <polyline points="18,40 24,35 30,40" />
      </g>
    </svg>
  );
}

function Photo({ src, w, h }: { src: string; w: number; h: number }) {
  return <img src={src} width={w} height={h} style={{ position: "absolute", top: 0, left: 0, width: w, height: h, objectFit: "cover" }} alt="" />;
}

function Shade({ w, h, from = 0.0, to = 0.85, color = "6,16,28" }: { w: number; h: number; from?: number; to?: number; color?: string }) {
  return (
    <div style={{
      position: "absolute", top: 0, left: 0, width: w, height: h, display: "flex",
      backgroundImage: `linear-gradient(180deg, rgba(${color},${from}) 30%, rgba(${color},${to}) 100%)`,
    }} />
  );
}

function IceBg({ c, w, h }: { c: TemplateCtx; w: number; h: number }) {
  return (
    <div style={{
      position: "absolute", top: 0, left: 0, width: w, height: h, display: "flex",
      backgroundImage: `radial-gradient(circle at 80% 10%, ${c.colors.accent}55 0%, transparent 45%), radial-gradient(circle at 10% 95%, ${c.colors.ice}33 0%, transparent 50%), linear-gradient(160deg, ${c.colors.bg} 0%, #000000 100%)`,
    }} />
  );
}

function Pill({ text, c, dark = false, size = 34 }: { text: string; c: TemplateCtx; dark?: boolean; size?: number }) {
  if (!text) return null;
  return (
    <div style={{
      display: "flex", alignSelf: "flex-start", padding: `${size * 0.55}px ${size * 1.1}px`, borderRadius: 999,
      background: dark ? c.colors.bg : c.colors.ice, color: dark ? c.colors.ice : c.colors.bg,
      fontFamily: "Manrope", fontWeight: 700, fontSize: size,
    }}>{text}</div>
  );
}

function Kicker({ text, c, color }: { text: string; c: TemplateCtx; color?: string }) {
  if (!text) return null;
  return (
    <div style={{ display: "flex", fontFamily: "Manrope", fontWeight: 700, fontSize: 30, letterSpacing: 5, color: color ?? c.colors.accent, textTransform: "uppercase" }}>
      {text}
    </div>
  );
}

function Lines({ text, style }: { text: string; style: Record<string, unknown> }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", ...style }}>
      {text.split("\n").filter(Boolean).map((l, i) => <div key={i} style={{ display: "flex" }}>{l}</div>)}
    </div>
  );
}

function titleSize(text: string, base: number) {
  const n = text.length;
  if (n <= 18) return base;
  if (n <= 30) return Math.round(base * 0.82);
  if (n <= 44) return Math.round(base * 0.68);
  return Math.round(base * 0.56);
}

const root = (w: number, h: number, bg: string): Record<string, unknown> => ({
  width: w, height: h, display: "flex", position: "relative", overflow: "hidden", background: bg, fontFamily: "Manrope",
});

// ---------------------------------------------------------------- templates

const S = STORY, F = FEED;

export const templates: TemplateDef[] = [
  {
    id: "story_photo_title", kind: "story", title: "Сторис: фото + заголовок", photo: "required", ...S,
    description: "Фото на весь экран, снизу заголовок, подзаголовок и кнопка-призыв. Универсальный формат для атмосферы, анонсов, новостей.",
    fields: [
      { key: "kicker", label: "Надзаголовок", max: 26 },
      { key: "title", label: "Заголовок", max: 48, required: true },
      { key: "subtitle", label: "Подзаголовок", max: 90 },
      { key: "cta", label: "Призыв", max: 26 },
    ],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        {c.photo && <Photo src={c.photo} w={S.width} h={S.height} />}
        <Shade w={S.width} h={S.height} from={0.05} to={0.92} />
        <div style={{ position: "absolute", top: 120, left: 80, display: "flex" }}><Wordmark c={c} size={30} color="#FFFFFF" /></div>
        <div style={{ position: "absolute", left: 80, right: 80, bottom: 300, display: "flex", flexDirection: "column", gap: 28 }}>
          <Kicker text={f(c, "kicker", 26)} c={c} />
          <div style={{ display: "flex", fontFamily: "Unbounded", color: "#FFFFFF", fontSize: titleSize(f(c, "title", 48), 92), lineHeight: 1.08 }}>{f(c, "title", 48)}</div>
          {f(c, "subtitle", 90) && <div style={{ display: "flex", color: "rgba(255,255,255,0.92)", fontSize: 40, lineHeight: 1.35, fontWeight: 500 }}>{f(c, "subtitle", 90)}</div>}
          <div style={{ display: "flex", marginTop: 16 }}><Pill text={f(c, "cta", 26)} c={c} /></div>
        </div>
      </div>
    ),
  },
  {
    id: "story_photo_minimal", kind: "story", title: "Сторис: чистое фото", photo: "required", ...S,
    description: "Фото почти без текста: короткая плашка сверху и логотип. Для живых моментов, закулисья, атмосферы.",
    fields: [{ key: "tag", label: "Плашка", max: 30, required: true }],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        {c.photo && <Photo src={c.photo} w={S.width} h={S.height} />}
        <Shade w={S.width} h={S.height} from={0} to={0.35} />
        <div style={{ position: "absolute", top: 150, left: 80, display: "flex" }}>
          <div style={{ display: "flex", padding: "18px 30px", borderRadius: 18, background: "rgba(0,0,0,0.6)", color: "#FFFFFF", fontSize: 40, fontWeight: 700 }}>{f(c, "tag", 30)}</div>
        </div>
        <div style={{ position: "absolute", bottom: 230, left: 80, display: "flex" }}><Wordmark c={c} size={26} color="#FFFFFF" /></div>
      </div>
    ),
  },
  {
    id: "story_offer", kind: "story", title: "Сторис: оффер", photo: "optional", ...S,
    description: "Крупная цифра (скидка, цена, температура), условия и призыв. Для акций, пакетов, первого визита.",
    fields: [
      { key: "kicker", label: "Надзаголовок", max: 26 },
      { key: "big", label: "Крупно (цифра)", max: 8, required: true },
      { key: "title", label: "Заголовок", max: 42, required: true },
      { key: "details", label: "Условия", max: 120 },
      { key: "cta", label: "Призыв", max: 26 },
    ],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        {c.photo ? <Photo src={c.photo} w={S.width} h={S.height} /> : <IceBg c={c} w={S.width} h={S.height} />}
        {c.photo && <Shade w={S.width} h={S.height} from={0.55} to={0.92} />}
        <div style={{ position: "absolute", top: 140, left: 80, display: "flex" }}><Wordmark c={c} size={30} /></div>
        <div style={{ position: "absolute", left: 80, right: 80, top: 520, display: "flex", flexDirection: "column", gap: 30 }}>
          <Kicker text={f(c, "kicker", 26)} c={c} />
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: f(c, "big", 8).length > 5 ? 190 : 260, color: c.colors.ice, lineHeight: 1 }}>{f(c, "big", 8)}</div>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 42), 72), color: "#FFFFFF", lineHeight: 1.1 }}>{f(c, "title", 42)}</div>
          {f(c, "details", 120) && <div style={{ display: "flex", fontSize: 38, color: "rgba(255,255,255,0.88)", lineHeight: 1.4 }}>{f(c, "details", 120)}</div>}
        </div>
        <div style={{ position: "absolute", left: 80, bottom: 300, display: "flex" }}><Pill text={f(c, "cta", 26)} c={c} size={38} /></div>
      </div>
    ),
  },
  {
    id: "story_question", kind: "story", title: "Сторис: вопрос/опрос", photo: "optional", ...S,
    description: "Вопрос аудитории. Опрос/слайдер-стикер добавляется вручную в приложении Instagram (API не умеет стикеры) — оставлено место внизу.",
    fields: [
      { key: "question", label: "Вопрос", max: 90, required: true },
      { key: "hint", label: "Подсказка", max: 60 },
    ],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        {c.photo ? <Photo src={c.photo} w={S.width} h={S.height} /> : <IceBg c={c} w={S.width} h={S.height} />}
        {c.photo && <Shade w={S.width} h={S.height} from={0.6} to={0.8} />}
        <div style={{ position: "absolute", top: 140, left: 80, display: "flex" }}><Wordmark c={c} size={28} /></div>
        <div style={{ position: "absolute", left: 80, right: 80, top: 480, display: "flex", flexDirection: "column", gap: 36 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", color: "#FFFFFF", fontSize: titleSize(f(c, "question", 90), 88), lineHeight: 1.12 }}>{f(c, "question", 90)}</div>
          {f(c, "hint", 60) && <div style={{ display: "flex", color: c.colors.accent, fontSize: 38, fontWeight: 700 }}>{f(c, "hint", 60)}</div>}
        </div>
        <div style={{ position: "absolute", left: 80, right: 80, bottom: 330, height: 260, borderRadius: 36, border: `4px dashed ${c.colors.ice}66`, display: "flex" }} />
      </div>
    ),
  },
  {
    id: "story_fact", kind: "story", title: "Сторис: факт/цифра", photo: "optional", ...S,
    description: "Образовательный факт с крупной цифрой. Без медицинских обещаний.",
    fields: [
      { key: "number", label: "Цифра", max: 8, required: true },
      { key: "title", label: "Заголовок", max: 60, required: true },
      { key: "body", label: "Текст", max: 170 },
      { key: "source", label: "Источник", max: 60 },
    ],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        {c.photo ? <Photo src={c.photo} w={S.width} h={S.height} /> : <IceBg c={c} w={S.width} h={S.height} />}
        {c.photo && <Shade w={S.width} h={S.height} from={0.65} to={0.9} />}
        <div style={{ position: "absolute", top: 140, left: 80, display: "flex" }}><Wordmark c={c} size={28} /></div>
        <div style={{ position: "absolute", left: 80, right: 80, top: 470, display: "flex", flexDirection: "column", gap: 34 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: 230, color: c.colors.ice, lineHeight: 1 }}>{f(c, "number", 8)}</div>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 60), 70), color: "#FFFFFF", lineHeight: 1.12 }}>{f(c, "title", 60)}</div>
          {f(c, "body", 170) && <div style={{ display: "flex", fontSize: 38, color: "rgba(255,255,255,0.88)", lineHeight: 1.42 }}>{f(c, "body", 170)}</div>}
        </div>
        {f(c, "source", 60) && <div style={{ position: "absolute", left: 80, bottom: 260, display: "flex", fontSize: 26, color: "rgba(255,255,255,0.68)" }}>{f(c, "source", 60)}</div>}
      </div>
    ),
  },
  {
    id: "post_photo_title", kind: "post", title: "Пост: фото + заголовок", photo: "required", ...F,
    description: "Фото 4:5 с заголовком в нижней части. Основной формат ленты.",
    fields: [
      { key: "title", label: "Заголовок", max: 56, required: true },
      { key: "subtitle", label: "Подзаголовок", max: 80 },
    ],
    render: (c) => (
      <div style={root(F.width, F.height, c.colors.bg)}>
        {c.photo && <Photo src={c.photo} w={F.width} h={F.height} />}
        <Shade w={F.width} h={F.height} from={0} to={0.88} />
        <div style={{ position: "absolute", top: 64, left: 72, display: "flex" }}><Wordmark c={c} size={24} color="#FFFFFF" /></div>
        <div style={{ position: "absolute", left: 72, right: 72, bottom: 84, display: "flex", flexDirection: "column", gap: 22 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 56), 74), color: "#FFFFFF", lineHeight: 1.1 }}>{f(c, "title", 56)}</div>
          {f(c, "subtitle", 80) && <div style={{ display: "flex", fontSize: 34, color: "#DCEBF6", lineHeight: 1.35 }}>{f(c, "subtitle", 80)}</div>}
        </div>
      </div>
    ),
  },
  {
    id: "post_quote", kind: "post", title: "Пост: цитата/отзыв", photo: "none", ...F,
    description: "Цитата клиента или атлета на ледяном фоне. Для отзывов и социального доказательства.",
    fields: [
      { key: "quote", label: "Цитата", max: 170, required: true },
      { key: "author", label: "Автор", max: 40 },
    ],
    render: (c) => (
      <div style={root(F.width, F.height, c.colors.bg)}>
        <IceBg c={c} w={F.width} h={F.height} />
        <div style={{ position: "absolute", top: 72, left: 72, display: "flex" }}><Wordmark c={c} size={24} /></div>
        <div style={{ position: "absolute", left: 72, right: 72, top: 300, display: "flex", flexDirection: "column", gap: 40 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: 150, color: c.colors.accent, lineHeight: 0.6 }}>“</div>
          <div style={{ display: "flex", fontSize: f(c, "quote", 170).length > 110 ? 50 : 60, color: "#FFFFFF", fontWeight: 700, lineHeight: 1.3 }}>{f(c, "quote", 170)}</div>
          {f(c, "author", 40) && <div style={{ display: "flex", fontSize: 34, color: c.colors.ice }}>— {f(c, "author", 40)}</div>}
        </div>
      </div>
    ),
  },
  {
    id: "post_tip", kind: "post", title: "Пост: совет/список", photo: "optional", ...F,
    description: "Короткий список из 2–3 пунктов (каждый с новой строки). Для образовательных постов.",
    fields: [
      { key: "kicker", label: "Надзаголовок", max: 26 },
      { key: "title", label: "Заголовок", max: 50, required: true },
      { key: "bullets", label: "Пункты (по строке)", max: 190, multiline: true, required: true },
    ],
    render: (c) => (
      <div style={root(F.width, F.height, c.colors.bg)}>
        {c.photo ? <Photo src={c.photo} w={F.width} h={F.height} /> : <IceBg c={c} w={F.width} h={F.height} />}
        {c.photo && <Shade w={F.width} h={F.height} from={0.7} to={0.92} />}
        <div style={{ position: "absolute", top: 64, left: 72, display: "flex" }}><Wordmark c={c} size={24} /></div>
        <div style={{ position: "absolute", left: 72, right: 72, top: 250, display: "flex", flexDirection: "column", gap: 34 }}>
          <Kicker text={f(c, "kicker", 26)} c={c} />
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 50), 70), color: "#FFFFFF", lineHeight: 1.12 }}>{f(c, "title", 50)}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 24, marginTop: 10 }}>
            {f(c, "bullets", 190).split("\n").filter(Boolean).slice(0, 4).map((b, i) => (
              <div key={i} style={{ display: "flex", gap: 22, alignItems: "flex-start" }}>
                <div style={{ display: "flex", width: 54, height: 54, borderRadius: 999, background: c.colors.ice, color: c.colors.bg, fontWeight: 700, fontSize: 28, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{i + 1}</div>
                <div style={{ display: "flex", fontSize: 38, color: "rgba(255,255,255,0.92)", lineHeight: 1.32, flex: 1 }}>{b.replace(/^[-•\d.\s]+/, "")}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
  },
  {
    id: "slide_cover", kind: "slide", title: "Карусель: обложка", photo: "optional", ...F,
    description: "Первый слайд карусели: сильный заголовок, подзаголовок, подсказка листать.",
    fields: [
      { key: "title", label: "Заголовок", max: 60, required: true },
      { key: "subtitle", label: "Подзаголовок", max: 70 },
    ],
    render: (c) => (
      <div style={root(F.width, F.height, c.colors.bg)}>
        {c.photo ? <Photo src={c.photo} w={F.width} h={F.height} /> : <IceBg c={c} w={F.width} h={F.height} />}
        {c.photo && <Shade w={F.width} h={F.height} from={0.2} to={0.9} />}
        <div style={{ position: "absolute", top: 64, left: 72, display: "flex" }}><Wordmark c={c} size={24} color="#FFFFFF" /></div>
        <div style={{ position: "absolute", left: 72, right: 72, bottom: 150, display: "flex", flexDirection: "column", gap: 26 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 60), 84), color: "#FFFFFF", lineHeight: 1.08 }}>{f(c, "title", 60)}</div>
          {f(c, "subtitle", 70) && <div style={{ display: "flex", fontSize: 36, color: "#DCEBF6", lineHeight: 1.35 }}>{f(c, "subtitle", 70)}</div>}
        </div>
        <div style={{ position: "absolute", right: 72, bottom: 64, display: "flex", alignItems: "center", gap: 14, fontSize: 30, fontWeight: 700, color: c.colors.ice }}>
          {{ lv: "pāršķir", ru: "листай", en: "swipe" }[c.lang ?? "ru"]}
          <svg width="40" height="24" viewBox="0 0 40 24"><path d="M2 12h34M26 3l10 9-10 9" stroke={c.colors.ice} strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </div>
      </div>
    ),
  },
  {
    id: "slide_point", kind: "slide", title: "Карусель: пункт", photo: "optional", ...F,
    description: "Слайд с номером, заголовком и текстом до 220 знаков. Основа обучающих каруселей.",
    fields: [
      { key: "title", label: "Заголовок", max: 50, required: true },
      { key: "body", label: "Текст", max: 220, required: true },
    ],
    render: (c) => (
      <div style={root(F.width, F.height, c.colors.bg)}>
        <IceBg c={c} w={F.width} h={F.height} />
        {c.photo && (
          <div style={{ position: "absolute", left: 72, right: 72, top: 72, height: 520, borderRadius: 36, overflow: "hidden", display: "flex" }}>
            <img src={c.photo} width={936} height={520} style={{ width: 936, height: 520, objectFit: "cover" }} alt="" />
          </div>
        )}
        <div style={{ position: "absolute", left: 72, right: 72, top: c.photo ? 650 : 200, display: "flex", flexDirection: "column", gap: 28 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: 44, color: c.colors.accent }}>{String(c.index ?? 1).padStart(2, "0")}</div>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 50), 60), color: "#FFFFFF", lineHeight: 1.12 }}>{f(c, "title", 50)}</div>
          <div style={{ display: "flex", fontSize: 36, color: "rgba(255,255,255,0.88)", lineHeight: 1.42 }}>{f(c, "body", 220)}</div>
        </div>
        {c.total ? <div style={{ position: "absolute", right: 72, bottom: 60, display: "flex", fontSize: 26, color: "rgba(255,255,255,0.68)" }}>{`${c.index}/${c.total}`}</div> : null}
      </div>
    ),
  },
  {
    id: "slide_cta", kind: "slide", title: "Карусель: финальный призыв", photo: "optional", ...F,
    description: "Последний слайд: вывод и призыв записаться/сохранить.",
    fields: [
      { key: "title", label: "Заголовок", max: 50, required: true },
      { key: "body", label: "Текст", max: 120 },
      { key: "cta", label: "Призыв", max: 30, required: true },
    ],
    render: (c) => (
      <div style={root(F.width, F.height, c.colors.bg)}>
        {c.photo ? <Photo src={c.photo} w={F.width} h={F.height} /> : <IceBg c={c} w={F.width} h={F.height} />}
        {c.photo && <Shade w={F.width} h={F.height} from={0.6} to={0.92} />}
        <div style={{ position: "absolute", left: 72, right: 72, top: 300, display: "flex", flexDirection: "column", gap: 34 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 50), 76), color: "#FFFFFF", lineHeight: 1.1 }}>{f(c, "title", 50)}</div>
          {f(c, "body", 120) && <div style={{ display: "flex", fontSize: 38, color: "rgba(255,255,255,0.88)", lineHeight: 1.4 }}>{f(c, "body", 120)}</div>}
          <div style={{ display: "flex", marginTop: 20 }}><Pill text={f(c, "cta", 30)} c={c} size={38} /></div>
        </div>
        <div style={{ position: "absolute", left: 72, bottom: 72, display: "flex", flexDirection: "column", gap: 10 }}>
          <Wordmark c={c} size={24} />
          <div style={{ display: "flex", fontSize: 28, color: "rgba(255,255,255,0.68)", marginTop: 10 }}>{`${c.handle} · ${c.address}`}</div>
        </div>
      </div>
    ),
  },
  {
    id: "reel_cover", kind: "reel_cover", title: "Обложка Reels", photo: "required", ...S,
    description: "Обложка ролика: кадр из видео + заголовок в безопасной зоне сетки профиля (центр 4:5).",
    fields: [{ key: "title", label: "Заголовок", max: 40, required: true }],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        {c.photo && <Photo src={c.photo} w={S.width} h={S.height} />}
        {c.layout === "top" || c.layout === "bottom"
          ? <div style={{ position: "absolute", top: 0, left: 0, width: S.width, height: S.height, display: "flex", backgroundImage: c.layout === "top" ? "linear-gradient(180deg, rgba(6,16,28,0) 8%, rgba(6,16,28,0.62) 22%, rgba(6,16,28,0.0) 48%)" : "linear-gradient(180deg, rgba(6,16,28,0) 52%, rgba(6,16,28,0.62) 76%, rgba(6,16,28,0.0) 92%)" }} />
          : <Shade w={S.width} h={S.height} from={0.1} to={0.6} />}
        <div style={{ position: "absolute", left: 80, right: 80, ...(c.layout === "top" ? { top: 330 } : c.layout === "bottom" ? { bottom: 330 } : { top: 760 }), display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: titleSize(f(c, "title", 40), 96), color: "#FFFFFF", lineHeight: 1.08 }}>{f(c, "title", 40)}</div>
        </div>
      </div>
    ),
  },
  {
    id: "reel_endcard", kind: "reel_endcard", title: "Финальная карточка Reels", photo: "none", ...S,
    description: "Последние 2 секунды ролика: логотип, призыв, адрес.",
    fields: [
      { key: "title", label: "Заголовок", max: 40, required: true },
      { key: "cta", label: "Призыв", max: 26, required: true },
    ],
    render: (c) => (
      <div style={root(S.width, S.height, c.colors.bg)}>
        <IceBg c={c} w={S.width} h={S.height} />
        <div style={{ position: "absolute", left: 80, right: 80, top: 640, display: "flex", flexDirection: "column", alignItems: "center", gap: 48 }}>
          <Wordmark c={c} size={54} />
          <div style={{ display: "flex", fontFamily: "Unbounded", fontSize: 64, color: "#FFFFFF", textAlign: "center", lineHeight: 1.15 }}>{f(c, "title", 40)}</div>
          <Pill text={f(c, "cta", 26)} c={c} size={40} />
          <div style={{ display: "flex", fontSize: 32, color: "rgba(255,255,255,0.68)" }}>{c.address}</div>
        </div>
      </div>
    ),
  },
];

export const templateById = Object.fromEntries(templates.map((t) => [t.id, t])) as Record<string, TemplateDef>;

export function templatesFor(format: "story" | "post" | "carousel" | "reel") {
  if (format === "story") return templates.filter((t) => t.kind === "story");
  if (format === "post") return templates.filter((t) => t.kind === "post");
  if (format === "carousel") return templates.filter((t) => t.kind === "slide");
  return templates.filter((t) => t.kind === "reel_cover" || t.kind === "reel_endcard");
}

/** Normalise AI/user field values against the template spec. */
export function sanitizeFields(t: TemplateDef, fields: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const spec of t.fields) {
    const v = String(fields[spec.key] ?? "");
    out[spec.key] = clip(spec.multiline ? v : v.replace(/\s*\n\s*/g, " "), spec.max);
  }
  return out;
}

// Re-export for the Lines helper (kept for future multi-line fields).
export { Lines };
