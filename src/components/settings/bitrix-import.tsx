"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api as request, ApiError } from "@/lib/api-client";
import { fmtDateTime } from "@/components/ui/datetime";
import { t } from "@/i18n";
import {
  BITRIX_DEALS_URL, BITRIX_KINDS, BITRIX_WINDOW, ackOf, chunkItems, isBitrixOrigin, parseBitrixMessage, parseBitrixFileMessage, BITRIX_ORIGIN,
  type BitrixAck, type BitrixFileAck, type BitrixKind,
} from "@/lib/import/bitrix/protocol";

type Progress = { received: number; saved: number; skipped: number; failed: number; batches: number; total?: number };
type Summary = { kinds: Record<string, number>; pipelines: { key: string; name: string; deals: number; sumCents: number }[]; contacts: number; companies: number; people: number; sensitive: number };
type BatchReply = { saved: number; skipped: number; failed: number; errors: { id: string; code: string }[] };
type FileReply = { ok: boolean; duplicate: boolean };
type FileProgress = { received: number; saved: number; duplicate: number; failed: number };
type RowError = { kind: BitrixKind | "files"; id: string; code: string; text?: string };

const EMPTY: Progress = { received: 0, saved: 0, skipped: 0, failed: 0, batches: 0 };

/** Подпись вида данных для владельца. */
const KIND_LABEL: Record<BitrixKind, () => string> = {
  users: () => t("orders.bitrix.kind.users"),
  statuses: () => t("orders.bitrix.kind.statuses"),
  categories: () => t("orders.bitrix.kind.categories"),
  fields: () => t("orders.bitrix.kind.fields"),
  productSections: () => t("orders.bitrix.kind.productSections"),
  products: () => t("orders.bitrix.kind.products"),
  companies: () => t("orders.bitrix.kind.companies"),
  requisites: () => t("orders.bitrix.kind.requisites"),
  bankDetails: () => t("orders.bitrix.kind.bankDetails"),
  contacts: () => t("orders.bitrix.kind.contacts"),
  leads: () => t("orders.bitrix.kind.leads"),
  deals: () => t("orders.bitrix.kind.deals"),
  productRows: () => t("orders.bitrix.kind.productRows"),
  activities: () => t("orders.bitrix.kind.activities"),
  timelineComments: () => t("orders.bitrix.kind.timelineComments"),
  smartItems: () => t("orders.bitrix.kind.smartItems"),
  olChats: () => t("orders.bitrix.kind.olChats"),
};
const kindLabel = (k: BitrixKind | "files") => (k === "files" ? t("orders.bitrix.kind.files") : KIND_LABEL[k]());
const ERR_LABEL: Record<string, () => string> = {
  no_contact: () => t("orders.bitrix.err.no_contact"), no_owner: () => t("orders.bitrix.err.no_owner"), bad_item: () => t("orders.bitrix.err.bad_item"), failed: () => t("orders.bitrix.err.failed"),
};

/**
 * Приёмник переноса: открывает Bitrix в отдельном окне, слушает пачки сборщика (только от портала HomeStory), сохраняет каждую
 * на сервере и отвечает подтверждением `gp-bitrix-ack` в то окно, откуда пачка пришла. Пачки обрабатываются строго по очереди.
 * Файлы приходят по одному (Blob, скачан окном Bitrix): страница отправляет каждый на POST /api/import/bitrix/file и отвечает
 * `gp-bitrix-file-ack`; на `gp-bitrix-file-check` — списком уже перенесённых (`gp-bitrix-file-have`), чтобы не качать их снова.
 */
export type BitrixPrevious = { at: string; contacts: number; deals: number; pipelines: { key: string; name: string; deals: number }[] };

export function BitrixImport({ previous = null }: { previous?: BitrixPrevious | null }) {
  const win = useRef<Window | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [progress, setProgress] = useState<Partial<Record<BitrixKind, Progress>>>({});
  const [errors, setErrors] = useState<RowError[]>([]);
  const [files, setFiles] = useState<FileProgress | null>(null);
  const bumpFiles = (p: Partial<FileProgress>) => setFiles((cur) => {
    const was = cur ?? { received: 0, saved: 0, duplicate: 0, failed: 0 };
    return { received: was.received + (p.received ?? 0), saved: was.saved + (p.saved ?? 0), duplicate: was.duplicate + (p.duplicate ?? 0), failed: was.failed + (p.failed ?? 0) };
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [listening, setListening] = useState(false);

  const bump = (kind: BitrixKind, p: Partial<Progress>) => setProgress((cur) => {
    const was = cur[kind] ?? EMPTY;
    const next: Progress = { ...was };
    for (const [k, v] of Object.entries(p) as [keyof Progress, number][]) next[k] = k === "total" ? v : (was[k] ?? 0) + v;
    return { ...cur, [kind]: next };
  });

  const finish = useCallback(async () => {
    try { setSummary(await request<Summary>("/api/import/bitrix")); } catch { /* сводка не обязательна */ }
    setDone(true);
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!isBitrixOrigin(e.origin)) return; // чужие окна молча игнорируются
      const source = e.source as Window | null;
      const fmsg = parseBitrixFileMessage(e.data);
      if (fmsg) {
        queue.current = queue.current.then(async () => {
          if (fmsg.type === "gp-bitrix-file-check") {
            let have: string[] = [];
            try { have = (await request<{ have: string[] }>(`/api/import/bitrix/file?ids=${encodeURIComponent(fmsg.ids.join(","))}`)).have; } catch { /* не знаем — сборщик пришлёт все */ }
            source?.postMessage({ type: "gp-bitrix-file-have", seq: fmsg.seq, ids: have }, BITRIX_ORIGIN);
            return;
          }
          bumpFiles({ received: 1 });
          let ack: BitrixFileAck;
          try {
            const form = new FormData();
            form.set("file", fmsg.blob, fmsg.name);
            for (const k of ["ownerKind", "ownerExternalId", "fileId", "name", "mime", "label"] as const) if (fmsg[k]) form.set(k, String(fmsg[k]));
            const r = await request<FileReply>("/api/import/bitrix/file", { method: "POST", body: form });
            bumpFiles(r.duplicate ? { duplicate: 1 } : { saved: 1 });
            ack = { type: "gp-bitrix-file-ack", seq: fmsg.seq, fileId: fmsg.fileId, ok: true, duplicate: r.duplicate };
          } catch (x) {
            const code = x instanceof ApiError && x.code ? x.code : "failed";
            const text = x instanceof Error ? x.message : t("orders.bitrix.page.saveFailed");
            bumpFiles({ failed: 1 });
            setErrors((cur) => [...cur, { kind: "files" as const, id: fmsg.fileId, code, text }].slice(-200));
            ack = { type: "gp-bitrix-file-ack", seq: fmsg.seq, fileId: fmsg.fileId, ok: false, error: code === "failed" ? text : code };
          }
          source?.postMessage(ack, BITRIX_ORIGIN);
        });
        return;
      }
      const msg = parseBitrixMessage(e.data);
      if (!msg) return;
      queue.current = queue.current.then(async () => {
        if (msg.type === "gp-bitrix-done") { await finish(); return; }
        const { kind, batch, items } = msg;
        bump(kind, { received: items.length, batches: 1, ...(msg.total !== undefined ? { total: msg.total } : {}) });
        let ack: BitrixAck;
        try {
          let saved = 0, skipped = 0, failed = 0;
          for (const part of chunkItems(items)) {
            const r = await request<BatchReply>("/api/import/bitrix", { method: "POST", body: { kind, items: part } });
            saved += r.saved; skipped += r.skipped; failed += r.failed;
            if (r.errors.length) setErrors((cur) => [...cur, ...r.errors.map((x) => ({ kind, ...x }))].slice(-200));
          }
          bump(kind, { saved, skipped, failed });
          ack = ackOf(kind, batch, { ok: true, saved: saved + skipped, failed });
        } catch (x) {
          const code = x instanceof ApiError && x.code ? x.code : undefined;
          const text = code === "fields_first" ? t("orders.bitrix.page.fieldsFirst", { kind: kindLabel(kind) }) : x instanceof Error ? x.message : t("orders.bitrix.page.saveFailed");
          setProblem(text);
          bump(kind, { failed: items.length });
          ack = ackOf(kind, batch, { ok: false, error: code ?? text });
        }
        source?.postMessage(ack, BITRIX_ORIGIN);
      });
    };
    window.addEventListener("message", onMessage);
    setListening(true);
    return () => window.removeEventListener("message", onMessage);
  }, [finish]);

  const openBitrix = () => { win.current = window.open(BITRIX_DEALS_URL, BITRIX_WINDOW); setDone(false); setProblem(null); };
  const kinds = BITRIX_KINDS.filter((k) => progress[k]);
  const firstPipe = summary?.pipelines.find((p) => p.deals > 0)?.key;

  return (
    <div className="space-y-5">
      {previous && !done && (
        <section className="card space-y-2 p-4" aria-labelledby="bx-prev-h" data-bitrix-previous>
          <h2 id="bx-prev-h" className="h2">{t("orders.bitrix.page.prevTitle")}</h2>
          <p className="text-sm">{t("orders.bitrix.page.prevLine", { date: fmtDateTime(previous.at, { year: true }), deals: previous.deals, contacts: previous.contacts })}</p>
          {previous.pipelines.length > 0 && <ul className="space-y-0.5 text-sm text-ink-2">{previous.pipelines.map((p) => <li key={p.key}><Link className="hover:text-primary hover:underline" href={`/crm/deals?p=${p.key}`}>{p.name}</Link>: <span className="num">{t("orders.bitrix.page.dealsN", { n: p.deals })}</span></li>)}</ul>}
          <p className="text-xs text-muted">{t("orders.bitrix.page.prevAgain")}</p>
        </section>
      )}
      <section className="card space-y-3 p-4">
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>{t("orders.bitrix.page.step1")}</li>
          <li>{t("orders.bitrix.page.step2")}</li>
          <li>{t("orders.bitrix.page.step3")}</li>
        </ol>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-primary min-h-[44px]" onClick={openBitrix}>{t("orders.bitrix.page.open")}</button>
          <span className="text-sm text-muted" aria-live="polite">{listening ? t("orders.bitrix.page.waiting") : ""}</span>
        </div>
        <p className="text-xs text-muted">{t("orders.bitrix.page.safety")}</p>
      </section>

      {problem && <div role="alert" className="rounded-lg bg-bad/10 px-4 py-3 text-sm text-bad-text">{problem}</div>}

      {(kinds.length > 0 || files) && (
        <section className="card p-4" aria-labelledby="bx-progress-h">
          <h2 id="bx-progress-h" className="h2 mb-2">{t("orders.bitrix.page.progress")}</h2>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-normal">{t("orders.bitrix.page.what")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.page.received")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.page.saved")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.page.failed")}</th></tr></thead>
            <tbody className="divide-y divide-line">
              {kinds.map((k) => { const p = progress[k]!; return (
                <tr key={k}><td className="py-1.5">{kindLabel(k)}</td>
                  <td className="num py-1.5 text-right">{p.received}{p.total ? ` / ${p.total}` : ""}</td>
                  <td className="num py-1.5 text-right">{p.saved + p.skipped}</td>
                  <td className={`num py-1.5 text-right ${p.failed ? "font-semibold text-bad-text" : ""}`}>{p.failed}</td></tr>
              ); })}
              {files && (
                <tr data-bitrix-files><td className="py-1.5">{kindLabel("files")}{files.duplicate > 0 && <span className="ml-2 text-xs text-muted">{t("orders.bitrix.page.filesDup", { n: files.duplicate })}</span>}</td>
                  <td className="num py-1.5 text-right">{files.received}</td>
                  <td className="num py-1.5 text-right">{files.saved + files.duplicate}</td>
                  <td className={`num py-1.5 text-right ${files.failed ? "font-semibold text-bad-text" : ""}`}>{files.failed}</td></tr>
              )}
            </tbody>
          </table>
          {errors.length > 0 && (
            <details className="mt-3">
              <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold">{t("orders.bitrix.page.errors", { n: errors.length })}</summary>
              <ul className="space-y-1 text-sm">{errors.slice(0, 100).map((e, i) => <li key={i}>{kindLabel(e.kind)} №{e.id}: {e.text ?? (ERR_LABEL[e.code] ?? ERR_LABEL.failed)()}</li>)}</ul>
            </details>
          )}
        </section>
      )}

      {done && (
        <section className="card space-y-3 p-4" aria-labelledby="bx-done-h">
          <h2 id="bx-done-h" className="h2">{t("orders.bitrix.page.doneTitle")}</h2>
          {summary ? (
            <>
              <p className="text-sm">{t("orders.bitrix.page.doneLine", { contacts: summary.contacts, companies: summary.companies, people: summary.people })}</p>
              <ul className="space-y-1 text-sm">{summary.pipelines.map((p) => <li key={p.key}>{p.name}: <span className="num">{t("orders.bitrix.page.dealsN", { n: p.deals })}</span></li>)}</ul>
              {summary.sensitive > 0 && <p className="text-xs text-muted">{t("orders.bitrix.page.sensitiveN", { n: summary.sensitive })}</p>}
            </>
          ) : <p className="text-sm text-muted">{t("orders.bitrix.page.noSummary")}</p>}
          <Link href={firstPipe ? `/crm/deals?p=${firstPipe}` : "/crm/deals"} className="btn-primary inline-flex min-h-[44px]">{t("orders.bitrix.page.openDeals")}</Link>
        </section>
      )}
    </div>
  );
}
