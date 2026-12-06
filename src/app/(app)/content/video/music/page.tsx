import { notFound } from "next/navigation";
import Link from "next/link";
import { guardNav } from "@/lib/page-guard";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ, getScope, scopeBiz } from "@/lib/scope";
import { canReadMusic } from "@/lib/video-editor/music-library";
import { LICENSE_NOTE } from "../music-library";
import { LibraryWithCatalog } from "../music-catalog";

export const dynamic = "force-dynamic";

/** Music library of the business: upload, listen, rename, tags, the default track of new projects, delete. */
export default async function MusicLibraryPage() {
  const s = await guardNav("content");
  if ((await loadFeatureFlags())["content.video"] !== true) notFound();
  const scope = await getScope();
  const businesses = scopeBiz(scope).filter((b) => canReadMusic(s, b));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/content/video" className="btn-quiet !px-2">← Все ролики</Link>
      </div>
      <div>
        <h1 className="h1">Музыка</h1>
        <p className="mt-1 text-sm text-muted">Треки бизнеса для роликов. Хранятся на сервере, открываются на любом устройстве. «Основной» трек подставляется в каждый новый ролик. {LICENSE_NOTE}</p>
      </div>
      {businesses.length === 0 ? (
        <div className="card p-4 text-sm text-muted">Библиотека доступна сотрудникам бизнеса.</div>
      ) : businesses.map((b) => (
        <section key={b} className="card space-y-3 p-4" aria-label={`Музыка: ${BIZ[b].name}`} data-testid={`music-${b}`}>
          <h2 className="h2">{BIZ[b].name}</h2>
          <LibraryWithCatalog business={b} canWrite={can(s, "content.write", { business: b })} />
        </section>
      ))}
    </div>
  );
}
