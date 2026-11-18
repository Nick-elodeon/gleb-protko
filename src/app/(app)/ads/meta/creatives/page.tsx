import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { creativeView } from "@/lib/marketing/creative/analytics";
import { MarketingHeader } from "@/components/marketing/header";

export const dynamic = "force-dynamic";
const DIM: Record<string, string> = { angle: "Угол", hookType: "Хук", character: "Персонаж", langText: "Язык" };
const fmt = (c?: number) => (c == null ? "" : `${(c / 100).toFixed(0)} €`);

/** «Креативы» (M3-8, J.4): срезы тегов с правилом «мало данных», усталость, gap пула. 390 px first: lists, not wide tables. */
export default async function CreativesPage({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.creatives"] !== true) redirect("/ads/meta");
  const ms = await marketingScope(s, (await searchParams).biz);
  const biz = ms.biz.filter((b) => can(s, "ads.creative.read", { business: b }));
  if (!biz.length) redirect("/marketing");
  const today = new Date().toISOString().slice(0, 10);
  const views = await Promise.all(biz.map((b) => creativeView(s, b, today)));
  return (
    <div className="page-wide space-y-6">
      <MarketingHeader ms={ms} title="Креативы" sub="Что работает по тегам. Вывод только при 3+ креативах по 1 000+ показов; иначе честно «мало данных»." />
      {views.map((v) => (
        <section key={v.business} aria-label={`Креативы ${v.business}`} className="space-y-3">
          {views.length > 1 && <h2 className="h2">{v.business === "polar" ? "Polar" : "HomeStory"}</h2>}
          <p className="text-sm text-muted">Объявлений: {v.total}, без меток: {v.untagged}.</p>
          <ul className="divide-y divide-line card" aria-label="Срезы тегов">
            {v.slices.length === 0 && <li className="p-3 text-sm text-muted">Тегов пока нет: назовите объявления по конвенции или разметьте вручную.</li>}
            {v.slices.map((r) => (
              <li key={`${r.dim}${r.value}`} className="flex flex-wrap justify-between gap-2 p-3 text-sm">
                <span><span className="text-muted">{DIM[r.dim]}:</span> <span className="font-semibold">{r.value}</span> · {r.creatives} кр.</span>
                <span>{r.status === "enough" ? `кликабельность ${Math.round((r.ctrRatio ?? 0) * 100)} % от медианы` : r.note}{v.money && r.spendCents != null ? ` · ${fmt(r.spendCents)}` : ""}</span>
              </li>
            ))}
          </ul>
          {v.fatigue.length > 0 && <div className="card p-3 text-sm"><h3 className="font-semibold">Усталость</h3><ul>{v.fatigue.map((f) => <li key={f.adId}>{f.adName}: {f.ageDays} дн., частота {f.frequency}, кликабельность −{f.ctrDropPct} %</li>)}</ul></div>}
          {v.gaps.length > 0 && <div className="card p-3 text-sm"><h3 className="font-semibold">Не хватает материала</h3><ul>{v.gaps.map((g) => <li key={g.angle}>{g.angle}: снять {g.shots.join(", ") || "—"}</li>)}</ul></div>}
        </section>
      ))}
    </div>
  );
}
