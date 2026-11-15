import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { MEDIA_KINDS, type MediaKind } from "@/lib/db/schema";
import { db, schema } from "@/lib/db";
import { Studio } from "./studio";
import { getScope } from "@/lib/scope";
import { integrationStatus } from "@/lib/env";
import { parseRigaLocal } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ idea?: string; new?: string; at?: string; format?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const assets = await db().select().from(schema.assets).where(and(ne(schema.assets.source, "render"), eq(schema.assets.visibility, "public"), inArray(schema.assets.kind, [...MEDIA_KINDS]))).orderBy(desc(schema.assets.createdAt)).limit(60);
  const ideas = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.used, false)).orderBy(schema.contentIdeas.createdAt).limit(40);
  const idea = sp.idea ? ideas.find((i) => i.id === sp.idea) ?? null : null;
  let at: string | null = null;
  try { at = sp.at ? parseRigaLocal(sp.at).toISOString() : null; } catch { at = null; }
  const format = (["story", "post", "carousel", "reel"] as const).find((f) => f === sp.format) ?? null;
  const ai = integrationStatus().ai;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">Фото, видео и голосовые из Telegram и с сайта. Выберите материалы, формат и бриф: {ai ? "AI соберёт пост и пришлёт на согласование." : "пост создастся черновиком, текст и кадры вы заполните сами."}</p>
      <Studio
        aiReady={ai}
        slot={at || format ? { at, format } : null}
        defaultBusiness={scope === "homestory" ? "homestory" : "polar"}
        assets={assets.map((a) => ({ id: a.id, kind: a.kind as MediaKind, key: a.storageKey, description: a.description, transcript: a.transcript, durationSec: a.durationSec, source: a.source, createdAt: a.createdAt.toISOString() }))}
        ideas={ideas.map((i) => ({ id: i.id, title: i.title, format: i.format, hook: i.hook, cta: i.cta, pillar: i.pillar }))}
        initialIdea={idea ? { id: idea.id, title: idea.title, format: idea.format, hook: idea.hook, cta: idea.cta, pillar: idea.pillar } : null}
      />
    </div>
  );
}
