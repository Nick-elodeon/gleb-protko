"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { InfoTip } from "@/components/ui/info-tip";
import { FilterChips } from "@/components/ui/filter-chips";
import { SOURCE_WORD, type JournalSource } from "@/lib/autopilot/journal-source";
import type { ExecState } from "@/lib/contracts";
import { HandoffButton } from "@/components/tasks/handoff-button";
import type { AdsPauseDTO } from "@/lib/ads/backtest/view";
import { t, intlLocale } from "@/i18n";

export type UnionDTO = {
  id: string; at: string; source: JournalSource; actor: string | null; title: string;
  exec: { state: ExecState; text: string } | null; note: string | null; href: string | null;
  undo?: { runId: string } | { proposalId: string } | null;
};

const EXEC_TONE: Record<ExecState, BadgeTone> = {
  undo_window: "warn", scheduled: "warn", needs_manual: "warn", done: "good", done_irreversible: "good", failed: "bad", cancelled: "muted", rejected: "muted", expired: "muted", stale: "muted",
};
const fmtAt = (iso: string) => new Date(iso).toLocaleString(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** «Отменить» в окне уровня 4: сообщение не уйдёт, текст останется в «Отправить вручную». */
function UndoButton({ undo }: { undo: NonNullable<UnionDTO["undo"]> }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { await api("/api/autopilot/undo", { method: "POST", body: undo }); toast.ok(t("autopilot.aiTabs.otmeneno")); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  return <button type="button" className="btn-secondary min-h-[44px]" onClick={go} disabled={busy}>{t("common.common.otmenit")}</button>;
}

/** «Журнал»: кто и что сделал за неделю. «Отменить» — только пока окно отмены открыто. */
export function JournalTab({ rows, shadow }: { rows: UnionDTO[]; shadow?: string | null }) {
  // «ИИ и правила» и «Люди» — раздельно: ответственность видна сразу, действия менеджеров не выглядят работой ИИ
  const [who, setWho] = useState<"auto" | "people">("auto");
  const shown = rows.filter((r) => (who === "people" ? r.source === "human" : r.source !== "human"));
  const nPeople = rows.filter((r) => r.source === "human").length;
  return (
    <section aria-label={t("common.common.zhurnal")} className="space-y-3">
      {shadow && (
        <p className="card px-4 py-3 text-body">
          {shadow} <InfoTip text={t("autopilot.aiTabs.iiProveryaetSebyaVchera")} />
        </p>
      )}
      <FilterChips label={t("autopilot.aiTabs.ktoDelal")} value={who} onChange={(v) => setWho(v === "people" ? "people" : "auto")}
        options={[{ value: "auto", label: t("autopilot.aiTabs.iiIPravila"), count: rows.length - nPeople }, { value: "people", label: t("autopilot.aiTabs.lyudi"), count: nPeople }]} />
      {!shown.length ? <p className="card px-4 py-6 text-body text-muted">{who === "people" ? t("autopilot.aiTabs.lyudiNichegoNeDelali") : t("autopilot.aiTabs.zaNedelyuNichegoNe")}</p> : (
        <>
          <p className="text-small text-muted">{who === "people" ? t("autopilot.aiTabs.lyudiPodskazka") : t("autopilot.aiTabs.zaDneyMetkaSleva")}</p>
          <ul className="card divide-y divide-line">
            {shown.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
                <span className="w-20 shrink-0 text-small font-semibold">{r.source === "human" && r.actor ? r.actor : SOURCE_WORD[r.source]}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-body">{r.href ? <Link href={r.href} className="link">{r.title}</Link> : r.title}</p>
                  {r.exec && <p className="mt-0.5 flex flex-wrap items-center gap-2 text-small"><StatusBadge tone={EXEC_TONE[r.exec.state]} label={r.exec.text} /></p>}
                  {r.note && <p className="mt-0.5 text-small text-muted">{r.note}</p>}
                </div>
                {r.undo && <UndoButton undo={r.undo} />}
                <time dateTime={r.at} className="shrink-0 text-small text-muted">{fmtAt(r.at)}</time>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export type AutoProcess = { key: string; title: string; levelWord: string; group: string };
export type PresetKey = "careful" | "normal" | "bold";
export type AutoDTO = {
  preset: PresetKey;
  presets: { key: PresetKey; title: string; does: string[]; tip: string }[];
  limits: { label: string; value: string }[];
  /** «Смело» реально действует: включены самостоятельные действия наружу. */
  autonomyOn: boolean;
  shadow: { line: string | null; items: { id: string; title: string; business: string | null; at: string; matched: boolean | null }[] };
  /** «Если бы ИИ сам ставил на паузу убыточное»: backtest за год + критерии автопаузы. Нет права смотреть рекламу — нет блока. */
  adsPause?: AdsPauseDTO | null;
  isOwner: boolean;
};

/** Итог backtest автопаузы и честная строка про исполнителя. Автоматически не включается ничего. */
function AdsPauseBlock({ d }: { d: AdsPauseDTO }) {
  return (
    <div className="card px-4 py-4">
      <h2 className="text-h">{t("autopilot.adsBacktest.title")}<InfoTip text={d.tip} /></h2>
      <p className={`mt-1 text-body ${d.enough ? "" : "text-muted"}`}>{d.line}</p>
      {d.worseLine && <p className="mt-1 text-small text-muted">{d.worseLine}</p>}
      {d.businesses.map((b) => (
        <div key={b.business} className="mt-3 border-t border-line pt-3">
          {d.businesses.length > 1 && <p className="text-small font-semibold">{b.name}</p>}
          {b.progress && <p className="text-body text-muted">{b.progress}</p>}
          {b.exec && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-body">{b.exec.text}</p>
              {b.exec.handoff && <HandoffButton title={b.exec.handoff.title} instruction={b.exec.handoff.instruction} href={b.exec.handoff.href} business={b.exec.handoff.business} hkey={b.exec.handoff.hkey} className="btn-secondary min-h-[44px]" />}
              {b.exec.href && b.exec.hrefLabel && <Link href={b.exec.href} className="link min-h-[44px] text-small">{b.exec.hrefLabel}</Link>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

/** «Без моего Да»: три режима, лимиты, «Что бы сделал ИИ» (тень), делегат. Процессы — под «Подробнее». */
export function AutoTab({ processes, d }: { processes: AutoProcess[]; d: AutoDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<PresetKey | null>(null);
  async function choose(p: PresetKey) {
    setBusy(p);
    try { await api("/api/ai/limits", { method: "PATCH", body: { preset: p } }); toast.ok(t("autopilot.aiTabs.rezhimSohranen")); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  return (
    <section aria-label={t("common.common.bezMoegoDa")} className="space-y-4">
      <div className="card px-4 py-4">
        <h2 className="text-h">{t("autopilot.aiTabs.chtoIiDelaetBez")}</h2>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {d.presets.map((p) => {
            const on = p.key === d.preset;
            return (
              <div key={p.key} className={`rounded-lg border px-3 py-3 ${on ? "border-ink" : "border-line"}`}>
                <p className="text-body font-semibold">{p.title}{on ? t("autopilot.aiTabs.vybran") : ""} <InfoTip text={p.tip} /></p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-small">{p.does.map((x) => <li key={x}>{x}</li>)}</ul>
                {d.isOwner && !on && <button type="button" className="btn-secondary mt-2 min-h-[44px]" disabled={!!busy} onClick={() => choose(p.key)}>{t("autopilot.aiTabs.vybrat")}</button>}
              </div>
            );
          })}
        </div>
        {d.preset === "bold" && !d.autonomyOn && <p className="mt-2 text-small text-muted">{t("autopilot.aiTabs.samostoyatelnyeDeystviyaNaruzhuPoka")}</p>}
      </div>

      <div className="card px-4 py-4">
        <h2 className="text-h">{t("autopilot.aiTabs.chtoBySdelalIi")}<InfoTip text={t("autopilot.aiTabs.iiZapisyvaetChtoPredlozhil")} /></h2>
        {d.shadow.line ? <p className="mt-1 text-body">{d.shadow.line}.</p> : <p className="mt-1 text-body text-muted">{d.shadow.items.length > 0 ? t("autopilot.aiTabs.sravnenieUtrom") : t("autopilot.aiTabs.pokaNechegoSravnitIi")}</p>}
        {d.shadow.items.length > 0 && (
          <ul className="mt-2 divide-y divide-line">
            {d.shadow.items.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-2 py-2 text-body">
                <span className="min-w-0 flex-1">{x.title}{x.business ? <span className="ml-2 text-small text-muted">{BIZ[x.business] ?? x.business}</span> : null}</span>
                {x.matched === true && <StatusBadge tone="good" label={t("autopilot.aiTabs.vySdelaliPohozhe")} />}
                {x.matched === false && <StatusBadge tone="muted" label={t("autopilot.aiTabs.vySdelaliInache")} />}
                <time dateTime={x.at} className="text-small text-muted">{fmtAt(x.at)}</time>
              </li>
            ))}
          </ul>
        )}
      </div>

      {d.adsPause && <AdsPauseBlock d={d.adsPause} />}

      <div className="card px-4 py-4">
        <h2 className="text-h">{t("common.common.limity")}</h2>
        <ul className="mt-2 space-y-1 text-body">{d.limits.map((l) => <li key={l.label}><span className="text-muted">{l.label}:</span> {l.value}</li>)}</ul>
      </div>

      <div className="card px-4 py-4">
        <h2 className="text-h">{t("autopilot.aiTabs.esliVasNetNa")}</h2>
        <p className="mt-1 text-body">{t("autopilot.aiTabs.zamestitelyaNetBezVashego")}</p>
      </div>

      <details className="card px-4 py-3">
        <summary className="min-h-[44px] cursor-pointer py-2 text-body font-semibold">{t("autopilot.aiTabs.podrobneeIsklyucheniyaPoProcessam", { length: processes.length })}</summary>
        <ul className="divide-y divide-line">
          {processes.map((p) => (
            <li key={p.key} className="flex flex-wrap items-center gap-2 py-2 text-body">
              <span className="min-w-0 flex-1">{p.title}<span className="ml-2 text-small text-muted">{p.group}</span></span>
              <span className="text-small font-medium">{p.levelWord}</span>
            </li>
          ))}
        </ul>
        <Link href="/autopilot?legacy=1" className="link mt-2 inline-block text-small">{t("autopilot.aiTabs.izmenitRezhimProcessa")}</Link>
      </details>
    </section>
  );
}

export type LessonDTO = {
  id: string; rule: string; business: string | null; status: string; ownerDirect: boolean; hard: boolean;
  /** Где правило реально учитывается (только подключённые помощники); пусто — запомнено, но пока не применяется. */
  usedBy: string[]; createdAt: string; hits: number;
  /** Область правила: «estimates» — правила разбора смет (свой раздел «Сметы»). */
  area?: string;
  /** Правило предложил менеджер (его комментарий): действует только после «Принять» владельца. */
  proposedBy?: string | null;
};

/** «Чему научился ИИ»: правила из ваших комментариев и уроков. ✕ — убрать сразу. */
export function LessonsTab({ lessons, isOwner }: { lessons: LessonDTO[]; isOwner: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  async function act(id: string, action: "archive" | "activate") {
    setBusy(id);
    try { await api(`/api/ai/lessons/${id}`, { method: "POST", body: { action } }); toast.ok(action === "archive" ? t("autopilot.aiTabs.praviloUbrano") : t("autopilot.aiTabs.praviloVklyucheno")); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  const fromManager = lessons.filter((l) => l.status === "candidate" && l.proposedBy);
  const ask = lessons.filter((l) => l.status === "candidate" && !l.proposedBy);
  const active = lessons.filter((l) => l.status === "active" && l.area !== "estimates");
  // правила смет (выучены на правках владельца и из «Что не так?») — свой раздел
  const estimates = lessons.filter((l) => l.status === "active" && l.area === "estimates");
  if (!lessons.length) {
    return (
      <section aria-label={t("autopilot.aiTabs.chemuNauchilsyaIi")} className="card px-4 py-6 text-body">
        <p>{t("autopilot.aiTabs.pokaIiNichemuNe")}</p>
        <p className="mt-1 text-muted">{t("autopilot.aiTabs.napishiteKommentariyKResheniyu")}</p>
        <p className="text-muted">{t("autopilot.aiTabs.kommentariyStanetPravilomI")}</p>
      </section>
    );
  }
  const row = (l: LessonDTO) => (
    <li key={l.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-body">{l.rule}</p>
        <p className="mt-0.5 text-small text-muted">
          {[l.proposedBy ? t("autopilot.aiTabs.predlozhil", { name: l.proposedBy }) : null, l.business ? BIZ[l.business] ?? l.business : t("autopilot.aiTabs.polarIHomestory"), l.hard ? t("autopilot.aiTabs.proveryaetsyaVsegda") : null,
            l.usedBy.length ? t("autopilot.aiTabs.iiUchtet", { usedBy: l.usedBy.join(", ") }) : t("autopilot.aiTabs.zapomnenoPokaNePrimenyaetsya")].filter(Boolean).join(" · ")}
        </p>
      </div>
      {isOwner && l.status === "candidate" && <button type="button" className="btn-primary min-h-[44px]" disabled={busy === l.id} onClick={() => act(l.id, "activate")}>{l.proposedBy ? t("autopilot.aiTabs.prinyat") : t("autopilot.aiTabs.zapomnit")}</button>}
      {isOwner && <button type="button" aria-label={t("autopilot.aiTabs.ubratPravilo")} title={t("autopilot.aiTabs.ubratPravilo")} className="btn-secondary min-h-[44px] min-w-[44px]" disabled={busy === l.id} onClick={() => act(l.id, "archive")}>✕</button>}
    </li>
  );
  return (
    <section aria-label={t("autopilot.aiTabs.chemuNauchilsyaIi")} className="space-y-4">
      {fromManager.length > 0 && (
        <div>
          <h2 className="text-h">{t("autopilot.aiTabs.predlozhilMenedzher")} <InfoTip text={t("autopilot.aiTabs.etoKommentariiKomandy")} /></h2>
          <ul className="card mt-2 divide-y divide-line">{fromManager.map(row)}</ul>
        </div>
      )}
      {ask.length > 0 && (
        <div>
          <h2 className="text-h">{t("autopilot.aiTabs.zapomnitKakPravilo")}<InfoTip text={t("autopilot.aiTabs.etoPravilaProDengi")} /></h2>
          <ul className="card mt-2 divide-y divide-line">{ask.map(row)}</ul>
        </div>
      )}
      {active.length > 0 && (
        <div>
          <h2 className="text-h">{t("autopilot.aiTabs.deystvuyutSeychas", { length: active.length })}</h2>
          <ul className="card mt-2 divide-y divide-line">{active.map(row)}</ul>
        </div>
      )}
      {estimates.length > 0 && (
        <div>
          <h2 className="text-h">{t("autopilot.aiTabs.smety", { length: estimates.length })} <InfoTip text={t("autopilot.aiTabs.smetyHint")} /></h2>
          <ul className="card mt-2 divide-y divide-line">{estimates.map(row)}</ul>
        </div>
      )}
    </section>
  );
}

export type LimitsDTO = {
  stop: { active: boolean; since: string | null; byName: string | null; reason: string | null };
  ai: { state: string; stateText: string; spentText: string; limitText: string; usedPercent: number };
  /** Расход по помощникам за месяц; `warn` — от 80 % своего лимита, `exhausted` — лимит исчерпан. */
  agents?: { key: string; title: string; spentText: string; limitText: string | null; warn: boolean; exhausted: boolean }[];
  isOwner: boolean; needs2fa: boolean;
};

/** «Лимиты»: состояние «Стоп всё» со снятием (владелец, код 2FA) и бюджет ИИ. */
export function LimitsTab({ d }: { d: LimitsDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  async function release(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { await api("/api/stop", { method: "POST", body: { action: "release", code: code.trim() || undefined } }); toast.ok(t("autopilot.aiTabs.stopSnyat")); setCode(""); router.refresh(); }
    catch (err) { toast.error(err); } finally { setBusy(false); }
  }
  return (
    <section aria-label={t("common.common.limity")} className="space-y-4">
      <div className="card px-4 py-4">
        <h2 className="text-h">{t("autopilot.aiTabs.stopVse")}</h2>
        {d.stop.active ? (
          <>
            <p className="mt-1 text-body text-bad-text">{t("common.common.vseOstanovleno")}{d.stop.since ? t("common.common.s", { since: fmtAt(d.stop.since) }) : ""}{d.stop.byName ? ` (${d.stop.byName})` : ""}{t("autopilot.aiTabs.iiSoobscheniyaKlientamPublikacii")}</p>
            {d.isOwner ? (
              <form onSubmit={release} className="mt-3 flex flex-wrap items-end gap-2">
                <button type="submit" className="btn-primary min-h-[44px]" disabled={busy}>{t("common.common.snyatStop")}</button>
              </form>
            ) : <p className="mt-2 text-small text-muted">{t("autopilot.aiTabs.snyatStopMozhetTolko")}</p>}
          </>
        ) : (
          <p className="mt-1 text-body">
            {t("autopilot.aiTabs.neVklyuchen")}<InfoTip text={t("autopilot.aiTabs.knopkaStopVShapke")} />
          </p>
        )}
      </div>
      <div className="card px-4 py-4">
        <h2 className="text-h">{t("autopilot.aiTabs.byudzhetIi")}</h2>
        <p className="mt-1 text-body">{d.ai.stateText}</p>
        <p className="mt-1 text-small text-muted">{t("autopilot.aiTabs.potrachenoIzVEtom", { spentText: d.ai.spentText, limitText: d.ai.limitText, usedPercent: Math.round(d.ai.usedPercent) })}</p>
        {!!d.agents?.length && (
          <ul className="mt-2 divide-y divide-line text-small">
            {d.agents.map((a) => (
              <li key={a.key} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1">{a.title}</span>
                <span>{a.spentText}{a.limitText ? t("autopilot.aiTabs.iz", { limitText: a.limitText }) : ""}</span>
                {a.exhausted ? <StatusBadge tone="bad" label={t("autopilot.aiTabs.limitIscherpan")} /> : a.warn ? <StatusBadge tone="warn" label={t("autopilot.aiTabs.pochtiIscherpan")} /> : null}
              </li>
            ))}
          </ul>
        )}
        <Link href="/autopilot/ai" className="link mt-2 inline-block text-small">{t("autopilot.aiTabs.rashodILimitIi")}</Link>
      </div>
    </section>
  );
}
