import { desc, eq, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { Studio } from "./studio";
import { getScope } from "@/lib/scope";

export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ idea?: string; new?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const assets = await db().select().from(schema.assets).where(ne(schema.assets.source, "render")).orderBy(desc(schema.assets.createdAt)).limit(60);
  const ideas = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.used, false)).orderBy(schema.contentIdeas.createdAt).limit(40);
  const idea = sp.idea ? ideas.find((i) => i.id === sp.idea) ?? null : null;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">Фото, видео и голосовые из Telegram и с сайта. Выберите материалы, формат и бриф: AI соберёт пост и пришлёт на согласование.</p>
      <Studio
        defaultBusiness={scope === "homestory" ? "homestory" : "polar"}
        assets={assets.map((a) => ({ id: a.id, kind: a.kind, key: a.storageKey, description: a.description, transcript: a.transcript, durationSec: a.durationSec, source: a.source, createdAt: a.createdAt.toISOString() }))}
        ideas={ideas.map((i) => ({ id: i.id, title: i.title, format: i.format, hook: i.hook, cta: i.cta, pillar: i.pillar }))}
        initialIdea={idea ? { id: idea.id, title: idea.title, format: idea.format, hook: idea.hook, cta: idea.cta, pillar: idea.pillar } : null}
      />
    </div>
  );
}
