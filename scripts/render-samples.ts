/** Renders every template with sample copy → ./samples/*.jpg (visual QA). */
import sharp from "sharp";
import { mkdir, writeFile } from "node:fs/promises";
import { renderFrame } from "../src/lib/render";
import { templates } from "../src/templates";
import { DEFAULT_BRAND } from "../src/lib/brand-defaults";

const sample: Record<string, Record<string, string>> = {
  story_photo_title: { kicker: "Šonedēļ", title: "Rīta ledus rituāls 7:00", subtitle: "3 minūtes +4 °C ūdenī un elpošana ar treneri. Vietas ierobežotas.", cta: "Pieraksties" },
  story_photo_minimal: { tag: "Пятница, 7:00 ❄️" },
  story_offer: { kicker: "Первый визит", big: "−30%", title: "Попробуй лёд с тренером", details: "Сессия с дыханием, сауной и чаем. До 30 ноября.", cta: "Записаться" },
  story_question: { question: "Сколько секунд ты выдержишь при +4 °C?", hint: "Отвечай в опросе ниже" },
  story_fact: { number: "+4°C", title: "Две купели — два уровня", body: "Начни с +7 °C, через пару визитов переходи на +4 °C. Тренер подскажет, сколько стоять.", source: "Polar Recovery Club" },
  post_photo_title: { title: "Ledus, elpa un klusums", subtitle: "Piņķi, 15 minūtes no Rīgas centra" },
  post_quote: { quote: "После тренировки — 3 минуты во льду, и на следующий день ноги как новые. Теперь это мой ритуал.", author: "клиент клуба" },
  post_tip: { kicker: "Первый раз", title: "Как подготовиться к купели", bullets: "Поешь за 1–2 часа до визита\nВозьми шлёпанцы и полотенце\nДыши медленно — тренер поможет" },
  slide_cover: { title: "5 ошибок в первый раз в ледяной воде", subtitle: "И как их избежать" },
  slide_point: { title: "Задерживать дыхание", body: "Первые 30 секунд тело хочет вдохнуть резко. Сделай длинный выдох через рот — так контроль возвращается быстрее." },
  slide_cta: { title: "Готов попробовать?", body: "Первая сессия с тренером: дыхание, купель +7 °C, сауна и чай.", cta: "Записаться" },
  reel_cover: { title: "3 минуты при +4 °C" },
  reel_endcard: { title: "Твой ритуал восстановления", cta: "Записаться" },
};

async function fakePhoto() {
  // Icy gradient with noise — stand-in for a real photo.
  const w = 1200, h = 1800;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9ED8F2"/><stop offset="0.5" stop-color="#3A7CA5"/><stop offset="1" stop-color="#0B2238"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="800" cy="500" r="260" fill="#E8F7FF" opacity="0.35"/><rect x="150" y="1100" width="900" height="420" rx="60" fill="#0E3A5A" opacity="0.6"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

async function main() {
  await mkdir("samples", { recursive: true });
  // Optional: SAMPLE_PHOTOS=a.jpg,b.jpg,c.jpg — real photos cycled through templates.
  const { readFile } = await import("node:fs/promises");
  const list = process.env.SAMPLE_PHOTOS?.split(",").filter(Boolean) ?? [];
  const photos = list.length ? await Promise.all(list.map((f) => readFile(f))) : [await fakePhoto()];
  let k = 0;
  for (const t of templates) {
    const t0 = Date.now();
    const { jpeg } = await renderFrame({
      templateId: t.id, fields: sample[t.id] ?? {}, photo: t.photo === "none" ? null : photos[k++ % photos.length],
      brand: DEFAULT_BRAND, index: 2, total: 6,
    });
    await writeFile(`samples/${t.id}.jpg`, jpeg);
    console.log(t.id, `${Date.now() - t0}ms`, `${Math.round(jpeg.length / 1024)}KB`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
