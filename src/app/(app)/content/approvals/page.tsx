import Link from "next/link";
import { and, desc, inArray } from "drizzle-orm";
import { getScope, scopeBiz } from "@/lib/scope";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { getAssets } from "@/lib/assets";
import { Empty, FormatBadge, StatusBadge } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function Approvals() {
  const biz = scopeBiz(await getScope());
  const rows = await db().select().from(schema.posts)
    .where(and(inArray(schema.posts.status, ["pending_approval", "ready", "generating", "failed"]), inArray(schema.posts.business, biz))).orderBy(desc(schema.posts.updatedAt)).limit(40);
  const outs = await getAssets(rows.map((r) => r.outputAssetIds[0]).filter(Boolean));
  const byId = new Map(outs.map((a) => [a.id, a]));
  const tz = env().TZ_BUSINESS;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">Черновики от AI. Одобрить можно здесь или кнопками в Telegram.</p>
      {rows.length === 0 ? <Empty title="Всё одобрено" text="Новые черновики появятся здесь." action={<Link href="/content/studio?new=1" className="btn-primary">Создать пост</Link>} /> : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((p) => {
            const a = p.outputAssetIds[0] ? byId.get(p.outputAssetIds[0]) : null;
            return (
              <Link key={p.id} href={`/content/posts/${p.id}`} className="card overflow-hidden transition hover:border-primary/40">
                <div className="aspect-[4/5] bg-frost">
                  {a?.kind === "image" && <img src={`/api/files/${a.storageKey}`} alt="" className="h-full w-full object-cover" />}
                  {a?.kind === "video" && <video src={`/api/files/${a.storageKey}`} muted preload="metadata" className="h-full w-full object-cover" />}
                </div>
                <div className="space-y-2 p-3">
                  <div className="flex flex-wrap gap-1.5"><FormatBadge format={p.format} /><StatusBadge status={p.status} /><span className="chip bg-frost uppercase text-muted">{p.language}</span></div>
                  <p className="line-clamp-2 text-sm">{p.error && p.status === "failed" ? p.error : p.caption || p.brief || "—"}</p>
                  <div className="text-xs text-muted">{formatInTimeZone(p.updatedAt, tz, "dd.MM HH:mm")} · кадров: {p.outputAssetIds.length}</div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
