"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Post = { id: string; business: string; title: string };
type Draft = { id: string; business: string; platform: string; headline: string; primaryText: string; cta: string; landingUrl: string; campaignName: string; status: string; lint: { block?: number; warn?: number; naming?: boolean | null; blockedMaterials?: { text: string }[]; findings?: { message: string }[] } };

/** M6-8: «Для объявления» — ad copy + link with UTM from a studio post. Nothing is sent to an ad cabinet: copy it by hand. */
export function AdDraftPanel({ posts, drafts }: { posts: Post[]; drafts: Draft[] }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  const save = async (body: Record<string, unknown>) => {
    if (busy) return; setBusy(true);
    try { await api("/api/marketing/ad-drafts", { method: "POST", body }); toast.ok("Черновик объявления сохранён"); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <section className="card space-y-3 p-4" aria-label="Для объявления">
      <h2 className="font-semibold">Для объявления</h2>
      <p className="text-sm text-muted">Текст и ссылка с метками для рекламного кабинета. Панель ничего не публикует в кабинет: скопируйте вручную. Название кампании система соберёт сама.</p>
      {posts.length === 0 ? <p className="text-sm text-muted">Сначала создайте пост в студии.</p> : (
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void save({ postId: f.get("post"), platform: f.get("platform"), headline: f.get("headline") || undefined, primaryText: f.get("text") || undefined, cta: f.get("cta") || undefined, landingBase: f.get("landing"), campaignName: f.get("campaign") }); }}>
          <label className="text-xs text-muted sm:col-span-2">Пост<select name="post" className="input mt-0.5 block w-full">{posts.map((p) => <option key={p.id} value={p.id}>{p.business === "polar" ? "Polar" : "HomeStory"} · {p.title}</option>)}</select></label>
          <label className="text-xs text-muted">Платформа<select name="platform" className="input mt-0.5 block w-full"><option value="meta">Meta</option><option value="google">Google</option></select></label>
          <label className="text-xs text-muted">Название кампании<input name="campaign" required className="input mt-0.5 block w-full" placeholder="prc_meta_book_riga_lv_intro_2611" /></label>
          <label className="text-xs text-muted">Заголовок<input name="headline" maxLength={120} className="input mt-0.5 block w-full" /></label>
          <label className="text-xs text-muted">Кнопка<input name="cta" maxLength={40} className="input mt-0.5 block w-full" placeholder="Записаться" /></label>
          <label className="text-xs text-muted sm:col-span-2">Текст (пусто — подпись поста)<textarea name="text" rows={3} maxLength={2000} className="input mt-0.5 block w-full" /></label>
          <label className="text-xs text-muted sm:col-span-2">Страница (https://…)<input name="landing" required className="input mt-0.5 block w-full" /></label>
          <button type="submit" className="btn-primary min-h-11 sm:col-span-2" disabled={busy}>Проверить и сохранить</button>
        </form>
      )}
      {drafts.length > 0 && (
        <ul className="divide-y divide-line">
          {drafts.map((d) => (
            <li key={d.id} className="space-y-1 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><b>{d.campaignName}</b><span className={d.status === "ready" ? "text-ok-text" : "text-warn-text"}>{d.status === "ready" ? "готов к переносу" : "не готов"}</span></div>
              {d.headline && <p className="font-semibold">{d.headline}</p>}
              <p className="whitespace-pre-line text-muted">{d.primaryText.slice(0, 300)}</p>
              <p className="break-all text-xs">{d.landingUrl}</p>
              {(d.lint.findings ?? []).map((f, i) => <p key={i} className="text-xs text-warn-text">{f.message}</p>)}
              {(d.lint.blockedMaterials ?? []).map((m, i) => <p key={`m${i}`} className="text-xs text-bad-text">Материал: {m.text}</p>)}
              {d.lint.naming === false && <p className="text-xs text-warn-text">Название кампании не по шаблону: атрибуция по имени не сработает.</p>}
              <button type="button" className="btn-ghost min-h-11" onClick={() => { void navigator.clipboard?.writeText([d.headline, d.primaryText, d.cta, d.landingUrl].filter(Boolean).join("\n\n")); toast.ok("Скопировано"); }}>Скопировать</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
