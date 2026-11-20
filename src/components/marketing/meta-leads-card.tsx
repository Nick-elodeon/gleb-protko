"use client";
import { useState, useTransition } from "react";
import { useToast } from "@/components/ui/index";
import { useStepUp } from "@/components/security/step-up";

type Page = { page: string; business: string; ok: boolean; note?: string };
type Json = { error?: string; pages?: Page[]; forms?: number; found?: number; added?: number; skipped?: number; failed?: number; stepUp?: boolean };
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

/** «Заявки из лид-форм Meta»: subscribe the bound Pages to new leads and load past ones into the CRM. */
export function MetaLeadsCard({ pages }: { pages: { name: string; business: string }[] }) {
  const toast = useToast(); const { guard, dialog } = useStepUp(); const [busy, start] = useTransition();
  const [out, setOut] = useState<Json | null>(null);
  async function post(body: object) {
    const r = await fetch("/api/integrations/meta-ads/leads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Json };
  }
  const run = (body: object, ok: (j: Json) => string) => start(async () => {
    const r = await guard(() => post(body), (x) => x.status === 403 && x.j.stepUp === true);
    if (!r.ok) { toast.show({ text: r.j.error ?? "Не получилось", tone: "bad" }); return; }
    setOut(r.j); toast.ok(ok(r.j));
  });
  return (
    <section className="card space-y-3 p-4" aria-labelledby="mleads-h">
      <div>
        <h2 id="mleads-h" className="font-semibold">Заявки из лид-форм Meta → CRM</h2>
        <p className="text-xs text-muted">Новая заявка становится контактом, сделкой и задачей «позвонить» за секунды. Нужны подключённые Страницы (Настройки → Соцсети) и право leads_retrieval у токена.</p>
      </div>
      {pages.length === 0
        ? <p role="status" className="rounded-xl border border-line px-3 py-2 text-sm">Страницы ещё не подключены: Настройки → Соцсети и публикации.</p>
        : <p className="text-sm text-ink-2">Страницы: {pages.map((p) => `${p.name} (${BIZ[p.business] ?? p.business})`).join(", ")}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary min-h-[44px]" disabled={busy || pages.length === 0} onClick={() => run({ action: "subscribe" }, (j) => `Подписано Страниц: ${(j.pages ?? []).filter((p) => p.ok).length} из ${(j.pages ?? []).length}`)}>Получать новые заявки</button>
        <button className="btn min-h-[44px]" disabled={busy || pages.length === 0} onClick={() => run({ action: "backfill", days: 90 }, (j) => `Загружено заявок: ${j.added ?? 0}, уже были: ${j.skipped ?? 0}`)}>Загрузить заявки за 90 дней</button>
      </div>
      {out?.pages && (
        <ul className="space-y-1 text-sm" role="status">
          {out.pages.map((p) => <li key={p.page} className={p.ok ? "text-ink-2" : "text-bad-text"}>{p.page} ({BIZ[p.business] ?? p.business}): {p.ok ? "готово" : "ошибка"}{p.note ? ` · ${p.note}` : ""}</li>)}
          {out.found !== undefined && <li className="text-ink-2">Форм {out.forms}, найдено заявок {out.found}, загружено {out.added}, уже были {out.skipped}{out.failed ? `, не удалось ${out.failed}` : ""}.</li>}
        </ul>
      )}
      {dialog}
    </section>
  );
}
