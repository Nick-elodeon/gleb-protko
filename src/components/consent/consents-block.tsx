import { consentOverview } from "@/lib/consent/service";
import { PURPOSE_LABEL, SOURCE_LABEL } from "@/lib/consent/purposes";
import { StatusPill } from "@/components/ui/status-pill";
import { fmt } from "@/lib/format";
import { ConsentForm, WithdrawButton } from "./consents-client";

/** «Согласия» in the client card (4C): current state per purpose, history, manual mark with its source, withdrawal. */
export async function ConsentsBlock({ contactId, canEdit }: { contactId: string; canEdit: boolean }) {
  const { rows, history } = await consentOverview(contactId);
  return (
    <section className="card p-4" aria-labelledby="consents-h" data-testid="consents-block">
      <h3 id="consents-h" className="mb-2 text-label font-semibold uppercase tracking-wide text-muted">Согласия</h3>
      {rows.length === 0 ? <p className="text-sm text-muted">Согласий нет: маркетинговые сообщения этому клиенту не уходят, служебные уходят.</p> : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.purpose} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-sm">
              <span className="min-w-0 flex-1">{PURPOSE_LABEL[r.purpose]}</span>
              <StatusPill tone={r.status === "granted" ? "done" : "muted"}>{r.status === "granted" ? "Есть" : r.status === "withdrawn" ? "Отозвано" : "Нет"}</StatusPill>
              <span className="w-full text-xs text-muted">{r.at ? fmt(r.at, "d MMM yyyy") : ""}{r.source ? ` · ${SOURCE_LABEL[r.source as keyof typeof SOURCE_LABEL]}` : r.legacy ? " · без записи в журнале (старая отметка)" : ""}{r.textVersion && r.textVersion !== "manual" ? ` · ${r.textVersion}` : ""}</span>
              {canEdit && r.status === "granted" && r.purpose !== "health_data" && <WithdrawButton contactId={contactId} purpose={r.purpose} channel={r.channel} />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && <ConsentForm contactId={contactId} />}
      {history.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-xs font-semibold text-muted">История ({history.length})</summary>
          <ol className="mt-2 space-y-1">
            {history.map((h) => <li key={h.id} className="text-xs text-ink-2">{fmt(h.createdAt, "d MMM yyyy, HH:mm")}: {h.status === "granted" ? "согласие" : "отзыв"} · {PURPOSE_LABEL[h.purpose]} · {SOURCE_LABEL[h.source]}{typeof h.evidence?.note === "string" && h.evidence.note ? ` · ${h.evidence.note}` : ""}</li>)}
          </ol>
        </details>
      )}
    </section>
  );
}
