"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { useSubmit } from "./use-submit";
import { t as tl } from "@/i18n";

export type MergeSide = {
  id: string; name: string; since: string; phone: string | null; email: string | null; address: string | null;
  language: string; ownerId: string | null; ownerName: string | null;
};
export type MergeData = {
  keep: MergeSide; other: MergeSide;
  /** Подписи способов связи обеих карточек («WhatsApp HS», «Instagram HS»…) — сохраняются все. */
  channels: string[];
  counts: { conversations: number; channels: string[]; deals: number; orders: number; estimates: number; files: number; notes: number; tasks: number };
};
type Field = "name" | "phone" | "email" | "address" | "language" | "owner";
const FIELDS: Field[] = ["name", "phone", "email", "address", "language", "owner"];

const LANG: Record<string, () => string> = { ru: () => tl("dedupe.lang.ru"), lv: () => tl("dedupe.lang.lv"), en: () => tl("dedupe.lang.en") };
const FIELD_LABEL: Record<Field, () => string> = {
  name: () => tl("dedupe.dialog.name"), phone: () => tl("dedupe.dialog.phone"), email: () => tl("dedupe.dialog.email"),
  address: () => tl("dedupe.dialog.address"), language: () => tl("dedupe.dialog.language"), owner: () => tl("dedupe.dialog.owner"),
};
const show = (f: Field, s: MergeSide): string | null => {
  switch (f) {
    case "name": return s.name || null;
    case "phone": return s.phone;
    case "email": return s.email;
    case "address": return s.address;
    case "language": return LANG[s.language]?.() ?? s.language;
    case "owner": return s.ownerName ?? null;
  }
};
const raw = (f: Field, s: MergeSide): string | null => (f === "language" ? s.language : f === "owner" ? s.ownerId : show(f, s));

/** «Склеить в одного клиента»: по каждому полю выбрать значение; остальное объединяется. Остаётся старшая карточка. */
export function MergeDialog({ open, onClose, data, onDistinct }: { open: boolean; onClose: () => void; data: MergeData; onDistinct?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { keep, other } = data;
  // по умолчанию — значение оставшейся карточки, а если его нет, то другой
  const [pick, setPick] = useState<Record<Field, "keep" | "other">>(() => Object.fromEntries(FIELDS.map((f) => [f, raw(f, keep) ? "keep" : "other"])) as Record<Field, "keep" | "other">);
  const [err, setErr] = useState<string | null>(null);
  const c = data.counts;
  const submit = () => run(async () => {
    setErr(null);
    try {
      await api(`/api/contacts/${keep.id}/merge`, { method: "POST", body: { otherId: other.id, choices: pick } });
      toast.ok(tl("dedupe.dialog.done"));
      onClose();
      router.push(`/crm/contacts/${keep.id}`);
      router.refresh();
    } catch (e) { setErr(errorMessage(e)); }
  });
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} persistent={busy} size="lg" title={tl("dedupe.dialog.title")} description={tl("dedupe.dialog.hint")}
      footer={<>
        {onDistinct && <button type="button" className="btn-quiet mr-auto min-h-[44px]" disabled={busy} onClick={onDistinct}>{tl("dedupe.banner.distinct")}</button>}
        <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={onClose}>{tl("dedupe.dialog.cancel")}</button>
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => void submit()} data-testid="merge-confirm">{busy ? tl("dedupe.dialog.merging") : tl("dedupe.dialog.merge")}</button>
      </>}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="merge-table">
          <thead><tr className="text-left text-xs text-muted">
            <th className="w-28 pb-2 font-medium">{tl("dedupe.dialog.field")}</th>
            <th className="pb-2 font-medium">{tl("dedupe.dialog.colSince", { name: keep.name || "—", since: keep.since })}</th>
            <th className="pb-2 font-medium">{tl("dedupe.dialog.colSince", { name: other.name || "—", since: other.since })}</th>
          </tr></thead>
          <tbody className="divide-y divide-line">
            {FIELDS.map((f) => {
              const a = show(f, keep), b = show(f, other);
              const same = raw(f, keep) === raw(f, other) || (!a && !b);
              return (
                <tr key={f}>
                  <th scope="row" className="py-2 pr-2 text-left font-normal text-muted">{FIELD_LABEL[f]()}</th>
                  {(["keep", "other"] as const).map((side) => {
                    const v = side === "keep" ? a : b;
                    const dup = side === "other" && same && !!b;
                    return (
                      <td key={side} className="py-1 pr-2">
                        {dup || (!v) ? <span className="text-muted">{dup ? `${b} ${tl("dedupe.dialog.same")}` : f === "owner" && side === "other" ? tl("dedupe.dialog.owner.none") : tl("dedupe.dialog.empty")}</span> : (
                          <label className={clsx("flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1", pick[f] === side ? "border-primary/40 bg-primary/10" : "border-line")}>
                            <input type="radio" name={`m-${f}`} className="h-4 w-4 accent-[rgb(var(--accent))]" checked={pick[f] === side} onChange={() => setPick({ ...pick, [f]: side })} disabled={same} />
                            <span className="min-w-0 break-words">{v}</span>
                          </label>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            <tr>
              <th scope="row" className="py-2 pr-2 text-left font-normal text-muted">{tl("dedupe.dialog.channels")}</th>
              <td colSpan={2} className="py-2 text-ink-2">{tl("dedupe.dialog.channelsKeep", { list: data.channels.join(", ") || "—" })}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="mt-4 rounded-lg bg-surface-sunken p-3">
        <div className="mb-2 text-label font-semibold text-muted">{tl("dedupe.dialog.moves")}</div>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><dt className="text-xl font-bold num">{c.conversations}</dt><dd className="text-muted">{tl("dedupe.dialog.mConv", { n: c.conversations })}{c.channels.length ? `: ${c.channels.join(", ")}` : ""}</dd></div>
          <div><dt className="text-xl font-bold num">{c.deals}</dt><dd className="text-muted">{tl("dedupe.dialog.mDeals", { n: c.deals })}</dd></div>
          <div><dt className="text-xl font-bold num">{c.orders + c.estimates}</dt><dd className="text-muted">{tl("dedupe.dialog.mOrders")}</dd></div>
          <div><dt className="text-xl font-bold num">{c.files}</dt><dd className="text-muted">{tl("dedupe.dialog.mFiles", { n: c.files })}</dd></div>
          <div className="col-span-2 sm:col-span-4"><dt className="sr-only">{tl("dedupe.dialog.mNotes", { n: c.notes, tasks: "" })}</dt><dd className="text-muted"><b className="num text-ink">{c.notes}</b> {tl("dedupe.dialog.mNotes", { n: c.notes, tasks: tl("dedupe.dialog.mTasks", { n: c.tasks }) })}</dd></div>
        </dl>
      </div>
      <p className="mt-3 text-xs text-muted">{tl("dedupe.dialog.keepNote", { name: keep.name || "—" })} {tl("dedupe.dialog.undoNote")}</p>
      {err && <p role="alert" className="mt-2 text-sm text-bad-text">{err}</p>}
    </Dialog>
  );
}

/** «Возможный дубль … Склеить / Это разные люди» — полоса на карточке клиента. */
export function DuplicateBannerClient({ thisId, otherId, otherName, since, why, score, data, canAct }: {
  thisId: string; otherId: string; otherName: string; since: string; why: string; score: number; data: MergeData | null; canAct: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const distinct = () => run(async () => {
    setErr(null);
    try { await api(`/api/contacts/${thisId}/not-duplicate`, { method: "POST", body: { otherId } }); toast.ok(tl("dedupe.banner.distinctDone")); setOpen(false); router.refresh(); }
    catch (e) { setErr(errorMessage(e)); }
  });
  return (
    <div role="region" aria-label={tl("dedupe.banner.title")} data-testid="duplicate-banner" className="mb-4 rounded-xl border border-warn/30 bg-warn/10 px-4 py-3 text-sm">
      <p><b className="text-warn-text">{tl("dedupe.banner.title")}</b>{" "}<Link href={`/crm/contacts/${otherId}`} className="font-semibold hover:underline">«{otherName || "—"}»</Link>{" "}{tl("dedupe.banner.text", { since, why, score })}</p>
      {canAct && data && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="btn-primary min-h-[44px]" onClick={() => setOpen(true)} disabled={busy} data-testid="duplicate-merge">{tl("dedupe.banner.merge")}</button>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={() => void distinct()} disabled={busy} data-testid="duplicate-distinct">{tl("dedupe.banner.distinct")}</button>
        </div>
      )}
      {err && <p role="alert" className="mt-1 text-bad-text">{err}</p>}
      {data && open && <MergeDialog open={open} onClose={() => setOpen(false)} data={data} onDistinct={() => void distinct()} />}
    </div>
  );
}

/** «Расклеить» в истории клиента (30 дней). */
export function UndoMergeRow({ keptId, mergeId, name, date, until }: { keptId: string; mergeId: string; name: string; date: string; until: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [ask, setAsk] = useState(false);
  const go = () => run(async () => {
    try { await api(`/api/contacts/${keptId}/unmerge`, { method: "POST", body: { mergeId } }); toast.ok(tl("dedupe.undo.done", { name })); setAsk(false); router.refresh(); }
    catch (e) { toast.error(e); setAsk(false); }
  });
  return (
    <li className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
      <span className="min-w-0 flex-1">{tl("dedupe.undo.row", { name, date, until })}</span>
      <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setAsk(true)} data-testid="unmerge">{tl("dedupe.undo.button")}</button>
      <ConfirmDialog open={ask} onClose={() => setAsk(false)} onConfirm={go} busy={busy} focusCancel title={tl("dedupe.undo.title")} description={tl("dedupe.undo.confirm", { name })} confirmLabel={tl("dedupe.undo.button")} cancelLabel={tl("dedupe.dialog.cancel")} />
    </li>
  );
}
