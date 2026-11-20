"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Sheet } from "@/components/ui/sheet";
import { StatusMenu } from "@/components/ui/status-menu";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { BizChip, BizDot, Icon } from "@/components/ui";
import { dm } from "@/lib/time";
import { RATING_WORDS, SOURCE_LABEL, STATUS_LABEL, isLow, stars } from "@/lib/feedback/types";
import type { FeedbackCard } from "@/lib/feedback/queries";
import type { Business } from "@/lib/db/schema";
import type { FeedbackSource, FeedbackStatus } from "@/lib/db/schema/feedback";
import { createIdeaAction, createManualAction, createPostAction, createTaskAction, setStatusAction, setTagsAction, type ActionResult } from "./actions";

export type RowView = {
  id: string; rating: number; text: string; contactName: string; business: Business; source: FeedbackSource; status: FeedbackStatus;
  createdAt: string; hasTask: boolean; publicOk: boolean; href: string;
};

const TONE: Record<FeedbackStatus, StatusTone> = { new: "waiting", in_progress: "progress", closed: "done" };
const OPTIONS = (["new", "in_progress", "closed"] as const).map((v) => ({ value: v, label: STATUS_LABEL[v], tone: TONE[v] }));

function Stars({ n, className }: { n: number; className?: string }) {
  return <span className={clsx("whitespace-nowrap tracking-[0.05em]", isLow(n) ? "text-bad-text" : "text-warn-text", className)} aria-label={`${n} из 5`} title={RATING_WORDS[n]}>{stars(n)}</span>;
}

export function FeedbackBoard({ items, filtered, resetHref, openId, card, canWrite, canAdd, businesses, closeHref, googleSet }: {
  items: RowView[]; filtered: boolean; resetHref: string; openId: string | null; card: FeedbackCard | null; canWrite: boolean; canAdd: boolean;
  businesses: Business[]; closeHref: string; googleSet: { polar: boolean; homestory: boolean };
}) {
  const router = useRouter();
  const idx = openId ? items.findIndex((i) => i.id === openId) : -1;
  const go = (href: string) => router.push(href, { scroll: false });
  return (
    <div className="space-y-4">
      {canAdd && <ManualForm businesses={businesses} />}
      {items.length === 0 ? (
        <EmptyState type={filtered ? "filtered" : "first"} title={filtered ? "По этим фильтрам отзывов нет" : "Отзывов пока нет"}
          text={filtered ? "Попробуйте другой период или сбросьте фильтры." : "Они появятся, когда клиенты оценят визит или заказ по ссылке из сообщения. Можно и добавить отзыв вручную."}
          action={filtered ? <Link href={resetHref} className="btn-ghost">Сбросить фильтры</Link> : undefined} />
      ) : (
        <ul className="card divide-y divide-line" aria-label="Отзывы">
          {items.map((r) => (
            <li key={r.id}>
              <Link href={r.href} scroll={false} aria-current={r.id === openId ? "true" : undefined}
                className={clsx("flex min-h-[64px] flex-col gap-1 px-4 py-3 hover:bg-stone sm:flex-row sm:items-center sm:gap-4", r.id === openId && "bg-stone")}>
                <div className="flex items-center gap-2 sm:w-[132px] sm:shrink-0">
                  <Stars n={r.rating} className="text-[16px]" />
                  <BizDot biz={r.business} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 text-sm">{r.text || <span className="text-muted">Без комментария</span>}</div>
                  <div className="mt-0.5 text-xs text-muted">{r.contactName || "Клиент не указан"} · {SOURCE_LABEL[r.source]} · {dm(r.createdAt, true)}{r.publicOk ? " · можно публиковать" : ""}</div>
                </div>
                <StatusPill tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</StatusPill>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Sheet open={!!card} onClose={() => go(closeHref)} size="md" title={card ? `${card.contact?.name || "Клиент не указан"}` : ""}
        meta={card && <><BizChip biz={card.row.business} /><span>{SOURCE_LABEL[card.row.source]}</span><span>{dm(card.row.createdAt, true)}</span></>}
        onPrev={idx > 0 ? () => go(items[idx - 1].href) : undefined} onNext={idx >= 0 && idx < items.length - 1 ? () => go(items[idx + 1].href) : undefined}>
        {card && <Card card={card} canWrite={canWrite} googleSet={googleSet[card.row.business]} />}
      </Sheet>
    </div>
  );
}

function Card({ card, canWrite, googleSet }: { card: FeedbackCard; canWrite: boolean; googleSet: boolean }) {
  const { row } = card;
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [tags, setTags] = useState(row.tags.join(", "));
  const done = async <T extends object>(p: Promise<ActionResult<T>>, ok: string, then?: (r: T) => void) => {
    const r = await p;
    if (!r.ok) return toast.error(new Error(r.error));
    toast.ok(ok);
    then?.(r);
    router.refresh();
  };
  const canPost = row.publicOk && row.text.trim().length > 0;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Stars n={row.rating} className="text-[26px]" />
        <span className="text-sm font-semibold">{row.rating} из 5, {RATING_WORDS[row.rating].toLowerCase()}</span>
        <span className="ml-auto">
          {canWrite
            ? <StatusMenu value={row.status} options={OPTIONS} onSelect={async (v) => { const r = await setStatusAction(row.id, v); if (!r.ok) throw new Error(r.error); router.refresh(); }} />
            : <StatusPill tone={TONE[row.status]}>{STATUS_LABEL[row.status]}</StatusPill>}
        </span>
      </div>

      <blockquote className={clsx("rounded-xl border border-line bg-stone p-4 text-[15px] leading-relaxed", !row.text && "text-muted")}>
        {row.text ? <span className="whitespace-pre-wrap">{row.text}</span> : "Клиент поставил оценку без комментария."}
      </blockquote>

      <dl className="divide-y divide-line/60 text-sm">
        {card.contact && <Row k="Клиент"><Link href={`/crm/contacts/${card.contact.id}`} className="underline">{card.contact.name || "Без имени"}</Link></Row>}
        {card.ref && <Row k={card.ref.label}><Link href={card.ref.href} className="underline">{card.ref.title}</Link></Row>}
        <Row k="Публикация">{row.publicOk ? "Клиент разрешил опубликовать отзыв" : "Публиковать нельзя: клиент не разрешал"}</Row>
        {row.submits > 1 && <Row k="Правки клиента">Оценку меняли: {row.submits - 1} раз</Row>}
        {card.handledByName && <Row k="Обработал">{card.handledByName}</Row>}
        {!googleSet && <Row k="Google">Ссылка на отзыв в Google не задана: клиентам она не показывается.</Row>}
        <Row k="Теги">
          {canWrite ? (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(() => done(setTagsAction(row.id, tags.split(",")), "Теги сохранены")); }}>
              <input className="input min-h-[40px]" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="сервис, цена, ожидание" aria-label="Теги через запятую" maxLength={200} />
              <button type="submit" className="btn-ghost min-h-[40px]" disabled={busy}>Сохранить</button>
            </form>
          ) : (row.tags.length ? row.tags.join(", ") : "—")}
        </Row>
      </dl>

      {(card.task || card.idea || card.post) && (
        <section aria-label="Что сделано по отзыву">
          <h3 className="mb-1 text-label font-semibold uppercase tracking-wide text-muted">Связано</h3>
          <ul className="space-y-1 text-sm">
            {card.task && <li>Задача: <Link href={card.task.href} className="underline">{card.task.title}</Link></li>}
            {card.idea && <li>Идея: <Link href={card.idea.href} className="underline">{card.idea.title}</Link></li>}
            {card.post && <li>Черновик поста: <Link href={card.post.href} className="underline">открыть</Link></li>}
          </ul>
        </section>
      )}

      {canWrite ? (
        <section aria-label="Действия" className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy}
            onClick={() => run(() => done(createTaskAction(row.id), "Задача создана", (r) => r.href && router.push(r.href)))}><Icon name="task" className="h-4 w-4" />{card.task ? "Открыть задачу" : "Создать задачу"}</button>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy}
            onClick={() => run(() => done(createIdeaAction(row.id), "Идея в лаборатории", (r) => r.href && router.push(r.href)))}><Icon name="flask" className="h-4 w-4" />{card.idea ? "Открыть идею" : "Идея в лабораторию"}</button>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy || (!canPost && !card.post)} title={canPost || card.post ? undefined : row.publicOk ? "У отзыва нет текста" : "Клиент не разрешил публиковать отзыв"}
            onClick={() => run(() => done(createPostAction(row.id), "Черновик поста создан", (r) => r.href && router.push(r.href)))}><Icon name="image" className="h-4 w-4" />{card.post ? "Открыть черновик" : "Взять в контент"}</button>
          {!canPost && !card.post && <p className="w-full text-xs text-muted">{row.publicOk ? "В контент нельзя: у отзыва нет текста." : "В контент нельзя: клиент не отметил «можно опубликовать отзыв»."}</p>}
        </section>
      ) : <p className="text-xs text-muted">Только чтение: менять отзывы могут владелец, менеджер и SMM.</p>}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex gap-3 py-2"><dt className="w-28 shrink-0 text-muted">{k}</dt><dd className="min-w-0 flex-1">{children}</dd></div>;
}

/** «Добавить отзыв вручную»: a spoken or Instagram review, a card from the venue. */
function ManualForm({ businesses }: { businesses: Business[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [open, setOpen] = useState(false);
  const [business, setBusiness] = useState<Business>(businesses[0] ?? "polar");
  const [rating, setRating] = useState(0);
  const [text, setText] = useState("");
  const [publicOk, setPublicOk] = useState(false);
  const submit = () => run(async () => {
    const r = await createManualAction({ business, rating, text, publicOk, tags: [] });
    if (!r.ok) return toast.error(new Error(r.error));
    toast.ok("Отзыв добавлен");
    setOpen(false); setRating(0); setText(""); setPublicOk(false);
    router.push(`/feedback?open=${r.id}`, { scroll: false });
    router.refresh();
  });
  if (!open) return <div className="flex justify-end"><button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen(true)}><Icon name="plus" className="h-4 w-4" />Добавить отзыв вручную</button></div>;
  return (
    <form className="card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="Новый отзыв">
      <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
        {businesses.length > 1 && (
          <label><span className="label">Бизнес</span>
            <select className="input min-h-[44px]" value={business} onChange={(e) => setBusiness(e.target.value as Business)}>
              {businesses.map((b) => <option key={b} value={b}>{b === "polar" ? "Polar" : "HomeStory"}</option>)}
            </select>
          </label>
        )}
        <fieldset><legend className="label">Оценка</legend>
          <div className="flex gap-1">{[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" aria-pressed={rating === n} aria-label={`${n} из 5`} onClick={() => setRating(n)}
              className={clsx("min-h-[44px] min-w-[44px] rounded-field border text-[18px]", rating === n ? "border-ink bg-stone-2" : "border-line bg-white")}><span className="text-warn-text">★</span><span className="ml-0.5 text-[13px]">{n}</span></button>
          ))}</div>
        </fieldset>
      </div>
      <label className="block"><span className="label">Что сказал клиент</span><textarea className="input" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <label className="flex min-h-[44px] items-center gap-3 text-sm"><input type="checkbox" checked={publicOk} onChange={(e) => setPublicOk(e.target.checked)} />Клиент разрешил публиковать отзыв</label>
      <div className="flex gap-2">
        <button type="submit" className="btn-primary min-h-[44px]" disabled={busy || rating < 1}>Добавить</button>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen(false)}>Отмена</button>
      </div>
    </form>
  );
}
