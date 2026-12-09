import { notFound } from "next/navigation";
import Link from "next/link";
import { InfoTip } from "@/components/ui/info-tip";
import { guardNav } from "@/lib/page-guard";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ, getScope, scopeBiz } from "@/lib/scope";
import { getBrand } from "@/lib/posts";
import { listRemixRuns, remixRunDto, remixSources } from "@/lib/remix/run";
import { RemixStudio } from "./remix-studio";

export const dynamic = "force-dynamic";

/** «Ремикс»: своё видео из материалов → две-три разные версии, каждая — черновик в «Видео» того же бизнеса. */
export default async function RemixPage({ searchParams }: { searchParams: Promise<{ material?: string }> }) {
  const sp = await searchParams;
  const s = await guardNav("content");
  const flags = await loadFeatureFlags();
  if (flags["content.video"] !== true || flags["content.remix"] !== true) notFound();
  const scope = await getScope();
  const businesses = scopeBiz(scope).filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }));
  const languages = Object.fromEntries(await Promise.all(businesses.map(async (b) => [b, (await getBrand(b)).defaultLanguages[0] ?? "ru"] as const)));
  const sources = businesses.length ? await remixSources(s, scope === "all" ? null : scope) : [];
  const runs = businesses.length ? await listRemixRuns(s, scope === "all" ? null : scope) : [];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/content/video" className="btn-quiet !px-2">← Видео</Link>
        <h1 className="h2">Ремикс</h1>
      </div>
      <p className="text-sm text-muted">
        Своё видео → две-три разные версии. Каждая — черновик во вкладке «Монтаж».
        <InfoTip text="Версии отличаются моментом, длиной, порядком сцен и титрами. Только для своих видео компании. Ничего не публикуется. Речь не режется посреди фразы, в конце нет заставки и логотипа." label="Как это работает" />
      </p>
      {businesses.length === 0 ? (
        <div className="card p-4 text-sm text-muted">Делать ремиксы может менеджер, владелец и SMM.</div>
      ) : (
        <RemixStudio
          businesses={businesses.map((b) => ({ id: b, name: BIZ[b].short }))}
          languages={languages}
          preselect={sp.material}
          sources={sources.map((m) => ({ id: m.id, assetId: m.assetId, name: m.title || m.name || "видео", bytes: m.bytes, durationSec: m.durationSec, business: m.business, createdAt: m.createdAt.toISOString() }))}
          runs={runs.map(remixRunDto)}
        />
      )}
    </div>
  );
}
