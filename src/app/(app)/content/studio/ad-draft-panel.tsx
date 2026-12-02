"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";

type Post = { id: string; business: string; title: string };
type Draft = { id: string; business: string; platform: string; headline: string; primaryText: string; cta: string; landingUrl: string; campaignName: string; status: string; lint: { block?: number; warn?: number; naming?: boolean | null; blockedMaterials?: { text: string }[]; findings?: { message: string }[] } };

/** M6-8: «Для объявления» — ad copy + link with UTM from a studio post. Copy it by hand, or «Запустить из панели» (Meta: through «Решения», created paused). */
export function AdDraftPanel({ posts, drafts }: { posts: Post[]; drafts: Draft[] }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  const save = async (body: Record<string, unknown>) => {
    if (busy) return; setBusy(true);
    try { await api("/api/marketing/ad-drafts", { method: "POST", body }); toast.ok(t("content.adDraftPanel.chernovikObyavleniyaSohranen")); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <details className="card space-y-3 p-4" aria-label={t("content.adDraftPanel.dlyaObyavleniya")}>
      <summary className="cursor-pointer font-semibold">{t("content.adDraftPanel.dlyaObyavleniya2")}<span className="text-sm font-normal text-muted">{t("content.adDraftPanel.tekstISsylkaDlya")}</span></summary>
      <p className="text-sm text-muted">{t("content.adDraftPanel.tekstISsylkaDlya2")}</p>
      {posts.length === 0 ? <p className="text-sm text-muted">{t("content.adDraftPanel.snachalaSozdaytePostV")}</p> : (
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void save({ postId: f.get("post"), platform: f.get("platform"), headline: f.get("headline") || undefined, primaryText: f.get("text") || undefined, cta: f.get("cta") || undefined, landingBase: f.get("landing"), campaignName: f.get("campaign") }); }}>
          <label className="text-xs text-muted sm:col-span-2">{t("content.common.post")}<select name="post" className="input mt-0.5 block w-full">{posts.map((p) => <option key={p.id} value={p.id}>{p.business === "polar" ? "Polar" : "HomeStory"} · {p.title}</option>)}</select></label>
          <label className="text-xs text-muted">{t("content.adDraftPanel.platforma")}<select name="platform" className="input mt-0.5 block w-full"><option value="meta">Meta</option><option value="google">Google</option></select></label>
          <label className="text-xs text-muted">{t("content.adDraftPanel.nazvanieKampaniiPoNemu")}<input name="campaign" required className="input mt-0.5 block w-full" placeholder={t("content.adDraftPanel.naprimerZapisNaPervoe")} /></label>
          <label className="text-xs text-muted">{t("content.common.zagolovok")}<input name="headline" maxLength={120} className="input mt-0.5 block w-full" /></label>
          <label className="text-xs text-muted">{t("content.adDraftPanel.knopka")}<input name="cta" maxLength={40} className="input mt-0.5 block w-full" placeholder={t("content.adDraftPanel.zapisatsya")} /></label>
          <label className="text-xs text-muted sm:col-span-2">{t("content.adDraftPanel.tekstPustoPodpisPosta")}<textarea name="text" rows={3} maxLength={2000} className="input mt-0.5 block w-full" /></label>
          <label className="text-xs text-muted sm:col-span-2">{t("content.adDraftPanel.stranicaHttps")}<input name="landing" required className="input mt-0.5 block w-full" /></label>
          <button type="submit" className="btn-primary min-h-11 sm:col-span-2" disabled={busy}>{t("content.adDraftPanel.proveritISohranit")}</button>
        </form>
      )}
      {drafts.length > 0 && (
        <ul className="divide-y divide-line">
          {drafts.map((d) => (
            <li key={d.id} className="space-y-1 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><b>{d.campaignName}</b><span className={d.status === "ready" ? "text-ok-text" : "text-warn-text"}>{d.status === "ready" ? t("content.adDraftPanel.gotovKPerenosu") : t("content.adDraftPanel.neGotov")}</span></div>
              {d.headline && <p className="font-semibold">{d.headline}</p>}
              <p className="whitespace-pre-line text-muted">{d.primaryText.slice(0, 300)}</p>
              <p className="break-all text-xs">{d.landingUrl}</p>
              {(d.lint.findings ?? []).map((f, i) => <p key={i} className="text-xs text-warn-text">{f.message}</p>)}
              {(d.lint.blockedMaterials ?? []).map((m, i) => <p key={`m${i}`} className="text-xs text-bad-text">{t("content.adDraftPanel.material", { text: m.text })}</p>)}
              {d.lint.naming === false && <p className="text-xs text-warn-text">{t("content.adDraftPanel.nazvanieKampaniiNePo")}</p>}
              {d.platform === "meta" && <a className="btn-primary min-h-11" href={`/marketing/launch?biz=${d.business}&draft=${d.id}`}>Запустить из панели</a>}
              <button type="button" className="btn-ghost min-h-11" onClick={() => { const text = [d.headline, d.primaryText, d.cta, d.landingUrl].filter(Boolean).join("\n\n"); (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"))).then(() => toast.ok(t("content.adDraftPanel.skopirovano")), () => toast.error("Не скопировалось: скопируйте вручную.")); }}>{t("content.adDraftPanel.skopirovat")}</button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
