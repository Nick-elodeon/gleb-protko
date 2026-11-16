import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { MEDIA_KINDS, type MediaKind } from "@/lib/db/schema";
import { db, schema } from "@/lib/db";
import { Studio } from "./studio";
import { getScope } from "@/lib/scope";
import { aiReady } from "@/lib/ai";
import { parseRigaLocal } from "@/lib/time";
import { integrationStatus } from "@/lib/env";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { STYLE_PRESETS, STYLE_PRESET_IDS } from "@/lib/content-core";
import { brandReadinessOf } from "@/lib/content/carousel/brand";
import { isGeminiImageReady } from "@/lib/content/carousel/images";

export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ idea?: string; new?: string; at?: string; format?: string; preset?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const assets = await db().select().from(schema.assets).where(and(ne(schema.assets.source, "render"), eq(schema.assets.visibility, "public"), inArray(schema.assets.kind, [...MEDIA_KINDS]))).orderBy(desc(schema.assets.createdAt)).limit(60);
  const ideas = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.used, false)).orderBy(schema.contentIdeas.createdAt).limit(40);
  const idea = sp.idea ? ideas.find((i) => i.id === sp.idea) ?? null : null;
  let at: string | null = null;
  try { at = sp.at ? parseRigaLocal(sp.at).toISOString() : null; } catch { at = null; }
  // `?preset=<id>` (from «Тренды → Стили → Создать в этом стиле», package D): a carousel with that goal preset preselected.
  const preset = STYLE_PRESET_IDS.find((id) => id === sp.preset) ?? null;
  const format = (["story", "post", "carousel", "reel"] as const).find((f) => f === sp.format) ?? (preset ? "carousel" : null);
  const ai = await aiReady();
  const flags = await loadFeatureFlags();
  const carousel = flags["content.carousel"] ? {
    presets: STYLE_PRESET_IDS.map((id) => ({ id, label: STYLE_PRESETS[id].label.ru, hint: STYLE_PRESETS[id].hint.ru })),
    geminiReady: await isGeminiImageReady(), voice: integrationStatus().stt,
    readiness: Object.fromEntries(await Promise.all((["polar", "homestory"] as const).map(async (b) => {
      const r = await brandReadinessOf(b);
      return [b, { ready: r.ready, done: r.done, required: r.required, missing: r.items.filter((i) => i.required && !i.done).map((i) => i.label) }] as const;
    }))),
  } : null;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">Фото, видео и голосовые из Telegram и с сайта. Выберите материалы, формат и бриф: {ai ? "AI соберёт пост и пришлёт на согласование." : "пост создастся черновиком, текст и кадры вы заполните сами."}</p>
      <Studio
        aiReady={ai}
        carousel={carousel}
        slot={at || format ? { at, format } : null}
        initialPreset={preset}
        defaultBusiness={scope === "homestory" ? "homestory" : "polar"}
        assets={assets.map((a) => ({ id: a.id, kind: a.kind as MediaKind, key: a.storageKey, description: a.description, transcript: a.transcript, durationSec: a.durationSec, source: a.source, createdAt: a.createdAt.toISOString() }))}
        ideas={ideas.map((i) => ({ id: i.id, title: i.title, format: i.format, hook: i.hook, cta: i.cta, pillar: i.pillar }))}
        initialIdea={idea ? { id: idea.id, title: idea.title, format: idea.format, hook: idea.hook, cta: idea.cta, pillar: idea.pillar } : null}
      />
    </div>
  );
}
