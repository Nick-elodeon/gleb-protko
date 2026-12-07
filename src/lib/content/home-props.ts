/** Server side of the home composer on «Сегодня»: who sees it and with which businesses, languages, colours and flags. */
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getBrand } from "@/lib/posts";
import { aiReady } from "@/lib/ai";
import { PICKABLE_TEMPLATES } from "@/lib/content/carousel/design";
import type { HomeBoardProps, HomeComposerProps } from "@/components/today/content-home";
import type { ContentLang } from "./home-brief";

type Biz = "polar" | "homestory";

/** null = the person has no content section (no composer, no work board). The composer needs the right to write content of a business. */
export async function homeContentProps(s: Session, scope: Biz | "all"): Promise<{ composer: HomeComposerProps | null; board: HomeBoardProps } | null> {
  if (!can(s, "nav.content")) return null;
  const flags = await loadFeatureFlags();
  const board: HomeBoardProps = { scope, flags: { library: flags["content.library"] === true, queue: flags["content.queue"] === true, plan: flags["content.plan"] === true } };
  const writable = (["polar", "homestory"] as const).filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }) && (scope === "all" || scope === b));
  const carousel = flags["content.carousel"] === true, plan = flags["content.plan"] === true;
  if (!writable.length || (!carousel && !plan)) return { composer: null, board };
  const brands = await Promise.all(writable.map(async (b) => [b, await getBrand(b)] as const));
  const languages = { polar: "lv", homestory: "lv" } as Record<Biz, ContentLang>;
  const colors: Partial<Record<Biz, string[]>> = {};
  for (const [b, brand] of brands) {
    const first = brand.defaultLanguages?.[0];
    languages[b] = first === "ru" || first === "en" ? first : "lv"; // one language per request, LV unless the brand says otherwise
    colors[b] = [brand.colors?.bg, brand.colors?.accent, brand.colors?.ink].filter((c): c is string => typeof c === "string");
  }
  return {
    board,
    composer: {
      businesses: writable, scope, languages, colors, templates: [...PICKABLE_TEMPLATES],
      flags: { carousel, plan, library: flags["content.library"] === true, trends: flags["content.trends"] === true },
      aiReady: await aiReady(),
    },
  };
}
