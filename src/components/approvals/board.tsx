"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Sheet, useSheetParam } from "@/components/ui/sheet";
import { ModalSheet } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { BizDot } from "@/components/ui";
import type { ApprovalView } from "@/lib/approvals/views";
import { ApprovalCard } from "./approval-card";
import { OneByOne } from "./one-by-one";
import { RISK_BAR, fmtWhen, leftLabel, resultLine } from "./format";
import { t } from "@/i18n";

type Mode = "pending" | "decided" | "expired";

/** Groups of approvals in «Ждут меня», one row each; click opens the ApprovalCard in the side panel (`?open=<id>`). */
export function ApprovalsBoard({ items, mode = "pending", owner, openBatches = [], extra = null }: {
  items: ApprovalView[]; mode?: Mode; owner?: boolean; openBatches?: { batchKey: string; count: number; undoUntil: string }[]; extra?: ApprovalView | null;
}) {
  const router = useRouter();
  const [openId, open, close] = useSheetParam("open");
  const [batch, setBatch] = useState<string | null>(null); // group name whose green sheet is open
  const [single, setSingle] = useState(false);
  const current = openId ? items.find((i) => i.id === openId) ?? (extra && extra.id === openId ? extra : null) : null;
  const idx = current ? items.indexOf(current) : -1;
  const groups = useMemo(() => {
    const m = new Map<string, ApprovalView[]>();
    for (const i of items) m.set(i.group, [...(m.get(i.group) ?? []), i]);
    return [...m.entries()];
  }, [items]);
  const refresh = () => router.refresh();
  const pendingList = items.filter((i) => i.status === "pending" && i.canDecide);

  return (
    <div className="space-y-6">
      {openBatches.map((b) => <BatchBanner key={b.batchKey} batch={b} onDone={refresh} />)}
      {mode === "pending" && pendingList.length > 1 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-white px-4 py-3">
          <p className="text-sm"><b>{pendingList.length}</b>{t("decisions.board.zhdutVashegoResheniya")}</p>
          <button type="button" className="btn-primary min-h-[44px]" onClick={() => setSingle(true)}>{t("decisions.common.razobratPoOdnoy")}</button>
        </div>
      )}
      {groups.map(([group, list]) => {
        const greens = mode === "pending" ? list.filter((i) => i.green) : [];
        return (
          <section key={group} className="space-y-2" aria-label={group}>
            <div className="flex flex-wrap items-center gap-2 px-1">
              <h2 className="flex items-baseline gap-2 text-sm font-semibold">{group} <span className="num font-normal text-muted">{list.length}</span></h2>
              {greens.length > 0 && <button type="button" className="btn-ghost ml-auto min-h-[44px] border-ok/40 text-ok-text" onClick={() => setBatch(group)}>{t("decisions.board.utverditZelenye", { length: greens.length })}</button>}
            </div>
            <ul className="card divide-y divide-line">
              {list.map((a) => <Row key={a.id} a={a} mode={mode} onOpen={() => open(a.id)} onDone={refresh} />)}
            </ul>
          </section>
        );
      })}

      <Sheet open={!!current} onClose={close} title={current?.title ?? ""} meta={current?.kindLabel} size="md"
        onPrev={idx > 0 ? () => open(items[idx - 1].id) : undefined} onNext={idx >= 0 && idx < items.length - 1 ? () => open(items[idx + 1].id) : undefined}>
        {current && <ApprovalCard a={current} owner={owner} onDone={() => { refresh(); close(); }} />}
      </Sheet>

      {batch && <GreenSheet group={batch} items={items.filter((i) => i.group === batch && i.green)} onClose={() => setBatch(null)} onDone={() => { setBatch(null); refresh(); }} />}
      {single && <OneByOne items={pendingList} owner={owner} onClose={() => { setSingle(false); refresh(); }} />}
    </div>
  );
}

function Row({ a, mode, onOpen, onDone }: { a: ApprovalView; mode: Mode; onOpen: () => void; onDone: () => void }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const left = mode === "pending" ? leftLabel(a.expiresAt) : null;
  const bad = a.checks.filter((c) => !c.ok);
  const isPost = a.kind === "post.publish";
  const thumb = isPost && typeof a.preview.imageKey === "string" ? a.preview.imageKey : null;
  const caption = isPost && typeof a.preview.text === "string" ? a.preview.text.trim() : "";
  const quick = mode === "pending" && a.green && a.canDecide;
  const approve = () => run(async () => {
    try {
      const r = await api<{ message?: string }>(`/api/approvals/${a.id}/decide`, { method: "POST", body: { decision: "approve" } });
      toast.ok(r.message ?? t("decisions.common.utverzhdeno"));
      onDone();
    } catch (e) { toast.error(e, t("decisions.common.neUdalosUtverdit")); }
  });
  return (
    <li className={clsx("relative flex flex-wrap items-center gap-x-3 gap-y-2 py-3 pl-5 pr-4 before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full", RISK_BAR[a.risk], a.stale && "bg-warn/5")}>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-start gap-3 text-left" aria-label={t("decisions.board.otkryt", { title: a.title })}>
        {thumb && <img src={`/api/files/${thumb}`} alt="" className="h-14 w-14 shrink-0 rounded-lg border border-line object-cover" />}
        <span className="min-w-0 flex-1"><span className="flex items-center gap-2">{a.business && <BizDot biz={a.business} />}<span className="truncate font-medium">{a.title}</span></span>
        <span className="mt-0.5 block text-sm text-muted">
          {mode === "pending" ? [a.requestedByName ? t("decisions.board.ot", { requestedByName: a.requestedByName }) : t("decisions.board.avtomatika"), left].filter(Boolean).join(" · ") : resultLine(a)}
          {a.stale && mode === "pending" && <b className="ml-2 text-warn-text">{t("decisions.board.ustarel")}</b>}
          {bad.length > 0 && mode === "pending" && <span className="ml-2 text-bad-text">✘ {bad[0].label}{bad.length > 1 ? ` +${bad.length - 1}` : ""}</span>}
        </span>
        {caption && mode === "pending" && <span className="mt-0.5 line-clamp-2 block whitespace-pre-line text-sm">{caption}</span>}
        </span>
      </button>
      {quick ? (
        <button type="button" className="btn-primary min-h-[44px] max-sm:w-full" disabled={busy} onClick={approve}>{isPost ? t("decisions.approvalCard.odobritIZaplanirovat") : a.primary}</button>
      ) : mode === "pending" ? (
        <button type="button" className="btn-ghost min-h-[44px] max-sm:w-full" onClick={onOpen}>{a.canDecide ? t("decisions.board.reshit") : t("common.common.otkryt")}</button>
      ) : (
        <span className="text-xs text-muted">{fmtWhen(a.decidedAt)}</span>
      )}
    </li>
  );
}

/** «Утвердить зелёные (N)»: a list with checkboxes, one tap; the batch waits 10 minutes and can be cancelled. */
function GreenSheet({ group, items, onClose, onDone }: { group: string; items: ApprovalView[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [off, setOff] = useState<Set<string>>(new Set());
  const ids = items.filter((i) => !off.has(i.id)).map((i) => i.id);
  const go = () => run(async () => {
    try {
      const r = await api<{ batchKey: string | null; approved: string[]; skipped: { id: string; reason: string }[] }>("/api/approvals/batch", { method: "POST", body: { ids } });
      const key = r.batchKey;
      if (r.approved.length && key) {
        toast.undo(t("decisions.board.utverzhdenoUydetCherezMin", { length: r.approved.length }), async () => { await api("/api/approvals/batch", { method: "POST", body: { cancel: key } }); onDone(); }, 600_000);
      }
      if (r.skipped.length) toast.error(new Error(t("common.common.neVoshli", { length: r.skipped.length, reason: r.skipped[0].reason })), t("decisions.board.chastNeUtverzhdena"));
      onDone();
    } catch (e) { toast.error(e, t("decisions.board.neUdalosUtverditPaket")); }
  });
  return (
    <ModalSheet open onClose={onClose} title={t("decisions.board.utverditZelenye2", { group })}
      footer={<><button type="button" className="btn-quiet min-h-[44px]" onClick={onClose}>{t("common.common.otmena")}</button><button type="button" className="btn-primary min-h-[44px]" disabled={busy || ids.length === 0} onClick={go}>{t("decisions.board.utverdit", { length: ids.length })}</button></>}>
      <p className="mb-2 text-sm text-muted">{t("decisions.board.nizkiyRiskProverkiProydeny")}</p>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {items.map((i) => (
          <li key={i.id}>
            <label className="flex min-h-[48px] cursor-pointer items-center gap-3 px-3 py-2">
              <input type="checkbox" className="h-5 w-5" checked={!off.has(i.id)} onChange={(e) => setOff((s) => { const n = new Set(s); if (e.target.checked) n.delete(i.id); else n.add(i.id); return n; })} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}</span><span className="block truncate text-xs text-muted">{i.summary}</span></span>
            </label>
          </li>
        ))}
      </ul>
    </ModalSheet>
  );
}

/** The server knows which batches are still cancellable (survives a reload). */
function BatchBanner({ batch, onDone }: { batch: { batchKey: string; count: number; undoUntil: string }; onDone: () => void }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const cancel = () => run(async () => {
    try { const r = await api<{ message?: string }>("/api/approvals/batch", { method: "POST", body: { cancel: batch.batchKey } }); toast.ok(r.message ?? t("decisions.board.paketOtmenen")); onDone(); }
    catch (e) { toast.error(e, t("decisions.board.neUdalosOtmenitPaket")); }
  });
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-ok/40 bg-ok/5 px-4 py-3 text-sm">
      <span className="flex-1"><b>{batch.count}</b>{t("decisions.board.utverzhdenoPaketomVypolnitsyaPosle", { undoUntil: fmtWhen(batch.undoUntil) })}</span>
      <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={cancel}>{t("decisions.board.otmenitPaket")}</button>
    </div>
  );
}
