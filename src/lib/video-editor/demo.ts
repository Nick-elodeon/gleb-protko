/** Demo data of the video editor: one HomeStory project with an invented transcript (no prices, no real people). */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { brandMontageStyle } from "./brand-style";
import { DEFAULT_BRAND, HOMESTORY_BRAND } from "@/lib/brand-defaults";
import { emptyProject, withWords, setOverlays, toDoc } from "./engine";
import { wordsFromText } from "./transcript";
import { templateOverlays } from "./templates";

export const DEMO_VIDEO_TITLE = "Демо: шторы для гостиной";
const SCRIPT = "Здравствуйте! Это демонстрационный ролик. Мы показываем, как выглядит монтаж в панели. Эээ, сначала выбираем ткань. Ткань ткань должна пропускать мягкий свет. Потом снимаем мерки и подбираем карниз. Записывайтесь на бесплатный замер.";

export async function seedDemoVideoProject(): Promise<string> {
  const [ex] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.title, DEMO_VIDEO_TITLE));
  if (ex) return ex.id;
  const style = brandMontageStyle({ name: HOMESTORY_BRAND.name, colors: HOMESTORY_BRAND.colors, typography: HOMESTORY_BRAND.typography }, "homestory");
  void DEFAULT_BRAND;
  const duration = 24;
  let p = withWords(emptyProject(style, duration), wordsFromText(SCRIPT, duration, [{ start: 0.5, end: 23 }]), "ru");
  p = setOverlays(p, templateOverlays("product", { brand: "HomeStory", title: "Шторы для гостиной", cta: "Запишитесь на замер" }, duration));
  const [row] = await db().insert(schema.videoProjects).values({
    business: "homestory", title: DEMO_VIDEO_TITLE, sourceName: "demo.mp4", sourceBytes: 1, durationSec: duration, speechLanguage: "ru", currentVersion: 1,
  }).returning();
  await db().insert(schema.videoVersions).values({ projectId: row.id, version: 1, doc: toDoc(p) as Record<string, unknown>, source: "import", note: "Демо" });
  return row.id;
}
