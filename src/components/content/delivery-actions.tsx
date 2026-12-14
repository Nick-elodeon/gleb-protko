"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { StatusPill, useToast, type StatusTone } from "@/components/ui/index";
import { ConfirmDialog } from "@/components/ui/confirm";
import { t } from "@/i18n";

export type ChipView = {
  id: string; network: string; label: string; manual: boolean; status: string; word: string; tone: "ok" | "warn" | "bad" | "info" | "muted";
  permalink: string | null; error: string | null;
};
const TONE: Record<ChipView["tone"], StatusTone> = { ok: "done", warn: "waiting", bad: "problem", info: "progress", muted: "muted" };

async function call(url: string, body: unknown, method = "POST") {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, j };
}

/** One per-account chip with the actions that fit its state. Rights are checked again on the server. */
export function DeliveryChip({ chip, canWrite, canResolve }: { chip: ChipView; canWrite: boolean; canResolve: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  // incident 14.12: cancelling a publication asks first (it is not queued again by itself)
  const [cancelAsk, setCancelAsk] = useState(false);
  const [url, setUrl] = useState("");
  const [cands, setCands] = useState<{ id: string; permalink: string | null; createdAt: string; text: string }[] | null>(null);

  const run = (body: object, msg: string) => start(async () => {
    const r = await call(`/api/content/deliveries/${chip.id}`, body);
    if (r.ok) { toast.ok(msg); setOpen(false); router.refresh(); } else toast.show({ text: r.j.error ?? "Не получилось", tone: "bad" });
  });
  const loadCands = () => start(async () => {
    const r = await call(`/api/content/deliveries/${chip.id}`, null, "GET");
    if (r.ok) setCands(r.j.items ?? []); else toast.show({ text: r.j.error ?? "Не удалось сверить", tone: "bad" });
  });

  return (
    <div className="rounded-lg border border-line p-2.5" data-testid="delivery-chip">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-small font-semibold text-ink">{chip.label}</span>
        <StatusPill tone={TONE[chip.tone]}>{chip.word}</StatusPill>
        {chip.permalink && <a href={chip.permalink} target="_blank" rel="noreferrer noopener" className="text-small font-semibold text-primary">Открыть ↗</a>}
      </div>
      {chip.error && <p className="mt-1 text-small text-muted">{chip.error}</p>}
      <ConfirmDialog open={cancelAsk} onClose={() => setCancelAsk(false)} danger focusCancel busy={pending}
        title={t("content.delivery.cancelTitle", { network: chip.label })} description={t("content.delivery.cancelText")}
        confirmLabel={t("content.delivery.cancelYes")} cancelLabel={t("content.delivery.cancelNo")}
        onConfirm={() => { run({ action: "cancel" }, "Отменено"); setCancelAsk(false); }} />
      <div className="mt-2 flex flex-wrap gap-2">
        {chip.status === "failed" && canWrite && <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => run({ action: "retry" }, "Поставили в очередь")}>Повторить</button>}
        {["queued", "failed"].includes(chip.status) && canWrite && <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => setCancelAsk(true)}>Отменить</button>}
        {chip.status === "queued" && chip.manual && canWrite && <button className="btn-primary min-h-[44px]" onClick={() => setOpen((v) => !v)}>Опубликовано вручную</button>}
        {chip.status === "unknown" && canResolve && <button className="btn-primary min-h-[44px]" onClick={() => { setOpen((v) => !v); if (!cands) loadCands(); }}>Сверить с аккаунтом</button>}
        {chip.status === "unknown" && !canResolve && <span className="text-small text-muted">Сверить может владелец.</span>}
      </div>
      {open && chip.manual && (
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); run({ action: "mark_manual", url: url.trim() }, "Отмечено как опубликованное"); }}>
          <label className="sr-only" htmlFor={`u-${chip.id}`}>Ссылка на публикацию</label>
          <input id={`u-${chip.id}`} className="input min-w-0 flex-1" inputMode="url" placeholder="Ссылка на публикацию (необязательно)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn-primary min-h-[44px]" disabled={pending}>Готово</button>
        </form>
      )}
      {open && chip.status === "unknown" && (
        <div className="mt-2 space-y-2 text-body">
          <p className="text-muted">Сеть не ответила: неизвестно, вышла ли публикация.</p>
          <p className="text-muted">Откройте аккаунт и сверьте. Сами мы ничего не отправим.</p>
          {cands === null ? <p className="text-muted">Смотрим последние публикации…</p> : cands.length === 0 ? <p className="text-muted">Недавних публикаций не найдено.</p> : (
            <ul className="space-y-1">{cands.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">{c.text || "Без текста"} <span className="text-muted">· {new Date(c.createdAt).toLocaleString("ru-RU")}</span></span>
                <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => run({ action: "resolve", outcome: "published", remoteId: c.id, url: c.permalink ?? "" }, "Отмечено как опубликованное")}>Это она</button>
              </li>))}</ul>
          )}
          <button className={clsx("btn-ghost min-h-[44px]")} disabled={pending} onClick={() => run({ action: "resolve", outcome: "not_published" }, "Вернули в очередь")}>Не вышла, отправить</button>
        </div>
      )}
    </div>
  );
}

export function PackageButton({ postId, className }: { postId: string; className?: string }) {
  return <a className={clsx("btn-ghost h-auto min-h-[44px] max-w-full whitespace-normal text-center", className)} href={`/api/content/posts/${postId}/package?download=1`} download>Скачать пакет публикации</a>;
}
