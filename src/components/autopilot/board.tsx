"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { LevelSwitch } from "./level-switch";
import { AutoBadge } from "./auto-badge";
import { PROCESS_GROUPS } from "@/lib/autopilot/catalog";
import { consequence, levelWord, type Level } from "@/lib/autopilot/levels";
import type { ProcessView } from "@/lib/autopilot/registry";
import type { JournalRow } from "@/lib/autopilot/journal";
import type { Lang, Preview, ProcessTexts } from "@/lib/autopilot/preview";
import { t as tl, intlLocale } from "@/i18n";

export type JournalDTO = Omit<JournalRow, "at" | "undoUntil"> & { at: string; undoUntil: string | null };
export type ContactOpt = { id: string; name: string; language: Lang };
type PauseDTO = { until: string | null; by: string | null; at: string } | null;

const TONE: Record<string, StatusTone> = { succeeded: "done", failed: "problem", waiting: "waiting", skipped: "muted", cancelled: "muted", pending: "progress", running: "progress" };
const LANGS: [Lang, string][] = [["ru", "RU"], ["lv", "LV"], ["en", "EN"]];
const fmtAt = (iso: string) => new Date(iso).toLocaleString(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function AutopilotBoard({ processes, journal, contacts, pause, canEdit, tab, summary }: {
  processes: ProcessView[]; journal: JournalDTO[]; contacts: ContactOpt[]; pause: PauseDTO; canEdit: boolean; tab: "processes" | "journal";
  summary: { auto: number; waiting: number; failed: number; savedText: string; failedRows: JournalDTO[] };
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const cur = processes.find((p) => p.key === open) ?? null;

  async function call(url: string, body: unknown, ok: string, key: string, method = "POST") {
    setBusy(key);
    try { await api(url, { method, body }); toast.ok(ok); router.refresh(); } catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  const groups = useMemo(() => PROCESS_GROUPS.map((g) => ({ g, items: processes.filter((p) => p.group === g) })).filter((x) => x.items.length), [processes]);

  return (
    <div className="space-y-5">
      <section aria-label={tl("autopilot.board.svodka")} className="card flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-[15px]">
        <span>{tl("autopilot.board.segodnyaSam")}<b>{summary.auto}</b></span>
        <span>{tl("autopilot.board.zhdetVas")}<b>{summary.waiting}</b>{summary.waiting > 0 && <Link href="/decisions" className="ml-2 text-ink underline">{tl("autopilot.board.otkrytResheniya")}</Link>}</span>
        <span>{tl("autopilot.board.upalo")}<b className={summary.failed ? "text-bad-text" : ""}>{summary.failed}</b></span>
        <span className="text-muted">{tl("autopilot.board.sekonomleno", { savedText: summary.savedText })}</span>
        <PauseControl pause={pause} canEdit={canEdit} onSet={(until) => call("/api/autopilot/pause", { until }, tl("autopilot.board.pauzaVklyuchenaKlientamNichego"), "pause")} onClear={() => call("/api/autopilot/pause", undefined, tl("autopilot.board.pauzaSnyata"), "pause", "DELETE")} busy={busy === "pause"} />
      </section>

      {summary.failedRows.length > 0 && (
        <section aria-label={tl("autopilot.board.upalo2")} className="rounded-panel border border-bad/30 bg-bad/5 p-4">
          <h2 className="text-[15px] font-semibold text-bad-text">{tl("autopilot.board.upalo3", { length: summary.failedRows.length })}</h2>
          <ul className="mt-2 space-y-2">
            {summary.failedRows.slice(0, 5).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-[14px]">
                <span className="min-w-0 flex-1">{r.title}{r.reason ? `: ${r.reason}` : ""} <span className="text-muted">· {fmtAt(r.at)}</span></span>
                {canEdit && !r.legacy && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy === r.id} onClick={() => call("/api/autopilot/retry", { runId: r.id }, tl("autopilot.board.zapuskPovtoren"), r.id)}>{tl("common.common.povtorit")}</button>}
                {canEdit && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy === r.ruleKey} onClick={() => call("/api/autopilot/enabled", { key: r.ruleKey, enabled: false }, tl("autopilot.board.processVyklyuchen"), r.ruleKey)}>{tl("autopilot.board.vyklyuchit")}</button>}
                {r.entity && <Link href={r.entity.href} className="btn-quiet min-h-[44px]">{tl("common.common.otkryt")}</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <nav aria-label={tl("common.common.razdely")} className="flex gap-1 border-b border-line">
        {([["processes", tl("autopilot.common.processy")], ["journal", tl("common.common.zhurnal")]] as const).map(([k, l]) => (
          <Link key={k} href={k === "processes" ? "/autopilot" : "/autopilot?tab=journal"} aria-current={tab === k ? "page" : undefined}
            className={clsx("min-h-[44px] border-b-2 px-4 py-2.5 text-[15px]", tab === k ? "border-ink font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>{l}</Link>
        ))}
        <Link href="/autopilot/ai" className="min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[15px] text-muted hover:text-ink">{tl("autopilot.common.iiIByudzhet")}</Link>
      </nav>

      {tab === "processes" ? (
        <div className="space-y-6">
          {groups.map(({ g, items }) => (
            <section key={g} aria-label={g}>
              <h2 className="mb-2 text-[13px] font-medium uppercase tracking-wide text-muted">{g}</h2>
              <ul className="divide-y divide-line rounded-panel border border-line bg-white">
                {items.map((p) => (
                  <li key={p.key}>
                    <button type="button" onClick={() => setOpen(p.key)} className="flex min-h-[56px] w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-sunken">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium text-ink">{p.title}</span>
                        <span className="block truncate text-caption text-muted">{p.when}{p.effective.reason ? ` · ${p.effective.reason}` : ""}</span>
                      </span>
                      <StatusPill tone={!p.enabled ? "muted" : p.effective.reason ? "waiting" : "done"}>{p.enabled ? levelWord(p.effective.level) : tl("autopilot.common.vyklyuchen")}</StatusPill>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : <JournalList rows={journal} />}

      {cur && (
        <ProcessSheet key={cur.key} p={cur} contacts={contacts} canEdit={canEdit} busy={busy === cur.key} onClose={() => setOpen(null)}
          onLevel={(l) => call("/api/autopilot/level", { key: cur.key, level: l }, tl("autopilot.board.rezhim", { l: levelWord(l) }), cur.key)}
          onEnabled={(v) => call("/api/autopilot/enabled", { key: cur.key, enabled: v }, v ? tl("autopilot.board.processVklyuchen") : tl("autopilot.board.processVyklyuchen"), cur.key)} />
      )}
    </div>
  );
}

function PauseControl({ pause, canEdit, onSet, onClear, busy }: { pause: PauseDTO; canEdit: boolean; onSet: (until: string | null) => void; onClear: () => void; busy: boolean }) {
  const [asking, setAsking] = useState(false);
  const [until, setUntil] = useState("");
  if (!canEdit && !pause) return null;
  if (pause) {
    return (
      <span className="ml-auto flex items-center gap-2">
        <StatusPill tone="problem">{tl("autopilot.board.pauzaVsehIshodyaschih")}{pause.until ? tl("autopilot.board.do", { until: pause.until.split("-").reverse().join(".") }) : ""}</StatusPill>
        {canEdit && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={onClear}>{tl("common.common.snyatPauzu")}</button>}
      </span>
    );
  }
  return (
    <span className="ml-auto flex flex-wrap items-center gap-2">
      {asking ? (
        <>
          <label className="flex items-center gap-2 text-[14px]">{tl("autopilot.board.do2")}<input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className="input min-h-[44px]" /></label>
          <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => { onSet(until || null); setAsking(false); }}>{tl("autopilot.board.vklyuchitPauzu")}</button>
          <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setAsking(false)}>{tl("common.common.otmena")}</button>
        </>
      ) : <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setAsking(true)}>{tl("autopilot.board.pauzaVsehIshodyaschih")}</button>}
    </span>
  );
}

function ProcessSheet({ p, contacts, canEdit, busy, onClose, onLevel, onEnabled }: {
  p: ProcessView; contacts: ContactOpt[]; canEdit: boolean; busy: boolean; onClose: () => void; onLevel: (l: Level) => void; onEnabled: (v: boolean) => void;
}) {
  const toast = useToast();
  const router = useRouter();
  const [contactId, setContactId] = useState(contacts[0]?.id ?? "");
  const [lang, setLang] = useState<Lang | null>(null);
  const [pv, setPv] = useState<{ preview: Preview; texts: ProcessTexts } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const sends = !!p.sends || !!p.texts;

  async function show(l: Lang | null) {
    if (!contactId) return;
    setLoading(true); setLang(l);
    try { setPv((await api("/api/autopilot/preview", { method: "POST", body: { key: p.key, contactId, lang: l ?? undefined } })) as { preview: Preview; texts: ProcessTexts }); } catch (e) { toast.error(e); } finally { setLoading(false); }
  }
  async function saveText() {
    if (draft == null) return;
    try { await api("/api/autopilot/text", { method: "PUT", body: { key: p.key, text: draft } }); toast.ok(tl("autopilot.board.tekstSohranen")); setDraft(null); await show(lang); router.refresh(); } catch (e) { toast.error(e); }
  }
  const eff = p.effective;
  const what = consequence(eff.level, { when: p.when, does: p.does, manualSend: eff.manualSend });
  return (
    <Sheet open onClose={onClose} size="md" title={p.title} meta={<><StatusPill tone={!p.enabled ? "muted" : "done"}>{p.enabled ? tl("autopilot.board.vklyuchen") : tl("autopilot.common.vyklyuchen")}</StatusPill><span>{p.group}</span></>}>
      <div className="space-y-5">
        <section aria-label={tl("autopilot.board.rezhim2")}>
          <h3 className="mb-2 text-[13px] font-medium uppercase tracking-wide text-muted">{tl("autopilot.board.kakRabotaet")}</h3>
          <LevelSwitch name={p.title} value={p.level} max={p.maxLevel as Level} risk={p.ceilingWhy} disabled={!canEdit || !p.enabled} busy={busy} onChange={onLevel} />
          {!canEdit && <p className="mt-1.5 text-caption text-muted">{tl("autopilot.board.rezhimMenyaetTolkoVladelec")}</p>}
        </section>
        <section aria-label={tl("autopilot.board.chtoBudet")} className="rounded-panel bg-surface-sunken p-3 text-[14px]">
          <div className="font-medium">{tl("autopilot.board.chtoBudet")}</div>
          <p className="mt-1">{what}</p>
          {eff.reason && (
            <p className="mt-2 text-warn-text">{tl("autopilot.board.seychasRabotaetKak", { level: levelWord(eff.level), reason: eff.reason })}{eff.action && <> <Link href={eff.action.href} className="underline">{eff.action.label}</Link></>}</p>
          )}
        </section>
        <section aria-label={tl("autopilot.board.shagi")}>
          <h3 className="mb-1 text-[13px] font-medium uppercase tracking-wide text-muted">{tl("autopilot.board.shagi")}</h3>
          <ol className="list-decimal space-y-0.5 pl-5 text-[14px]">{p.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        </section>
        <section aria-label={tl("autopilot.board.statistika")} className="text-[14px] text-muted">
          {tl("autopilot.board.zaDneyZapuskovSdelano", { runs: p.stats30d.runs, succeeded: p.stats30d.succeeded, skipped: p.stats30d.skipped, failed: p.stats30d.failed })}
          {p.stats30d.failed > 0 && <> <Link href={`/autopilot?tab=journal&rule=${encodeURIComponent(p.key)}`} className="text-ink underline">{tl("autopilot.board.smotretVZhurnale")}</Link></>}
        </section>
        {sends && (
          <section aria-label={tl("autopilot.board.teksty")}>
            <h3 className="mb-2 text-[13px] font-medium uppercase tracking-wide text-muted">{tl("autopilot.board.tekstKlientu")}</h3>
            {contacts.length === 0 ? <p className="text-[14px] text-muted">{tl("autopilot.board.netKlientovDlyaPrimera")}</p> : (
              <div className="space-y-2">
                <label className="block text-[14px]">{tl("autopilot.board.pokazatNaKliente")}
                  <select className="input mt-1 min-h-[44px] w-full" value={contactId} onChange={(e) => { setContactId(e.target.value); setPv(null); }}>
                    {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
                <div role="group" aria-label={tl("autopilot.board.yazyk")} className="flex gap-1.5">
                  {LANGS.map(([l, t]) => <button key={l} type="button" aria-pressed={(pv?.preview.lang ?? lang) === l} className={clsx("min-h-[44px] min-w-[56px] rounded-control border px-3 text-[14px]", (pv?.preview.lang ?? lang) === l ? "border-ink bg-ink text-white" : "border-line bg-white")} onClick={() => show(l)}>{t}</button>)}
                  <button type="button" className="btn-ghost min-h-[44px]" disabled={loading} onClick={() => show(null)}>{loading ? "…" : tl("autopilot.board.pokazat")}</button>
                </div>
                {pv && (
                  <div className="rounded-panel border border-line bg-white p-3 text-[14px]">
                    <p className="whitespace-pre-wrap">{pv.preview.text || tl("autopilot.board.tekstPust")}</p>
                    {pv.preview.fallbackToRu && <p className="mt-2 text-caption text-warn-text">{tl("autopilot.board.perevodaNaPokaNet", { lang: pv.preview.lang.toUpperCase() })}</p>}
                    {pv.preview.missing.length > 0 && <p className="mt-2 text-caption text-warn-text">{tl("autopilot.board.neHvataetDannyhU", { missing: pv.preview.missing.join(", ") })}</p>}
                    <p className="mt-2 text-caption text-muted">{tl("autopilot.board.etoProsmotrNichegoNe")}</p>
                  </div>
                )}
                {canEdit && pv?.texts.editable && (draft == null
                  ? <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setDraft(pv.texts.ru ?? "")}>{tl("autopilot.board.pravitTekstRu")}</button>
                  : <div className="space-y-2"><textarea className="input w-full" rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={tl("autopilot.board.russkiyTekst")} />
                    <div className="flex gap-2"><button type="button" className="btn-primary min-h-[44px]" onClick={saveText}>{tl("common.common.sohranit")}</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setDraft(null)}>{tl("common.common.otmena")}</button></div></div>)}
              </div>
            )}
          </section>
        )}
        {canEdit && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => onEnabled(!p.enabled)}>{p.enabled ? tl("autopilot.board.vyklyuchitProcess") : tl("autopilot.board.vklyuchitProcess")}</button>}
      </div>
    </Sheet>
  );
}

function JournalList({ rows }: { rows: JournalDTO[] }) {
  if (rows.length === 0) return <p className="rounded-panel border border-line bg-white p-6 text-[15px] text-muted">{tl("autopilot.board.pokaNichegoNeZapuskalos")}</p>;
  return (
    <ul className="divide-y divide-line rounded-panel border border-line bg-white">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-[14px]">
          <span className="w-28 shrink-0 text-muted">{fmtAt(r.at)}</span>
          <span className="min-w-0 flex-1">
            <span className="font-medium">{r.title}</span> <AutoBadge />
            {r.reason && <span className="block text-muted">{r.reason}</span>}
            {r.approvedBy && <span className="block text-caption text-muted">{tl("autopilot.board.utverzhdeno", { approvedBy: r.approvedBy })}</span>}
          </span>
          <StatusPill tone={TONE[r.status] ?? "neutral"}>{r.statusWord}</StatusPill>
          {r.entity && <Link href={r.entity.href} className="btn-quiet min-h-[44px]">{tl("common.common.otkryt")}</Link>}
        </li>
      ))}
    </ul>
  );
}
