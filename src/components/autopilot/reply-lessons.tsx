"use client";
/**
 * «Чему научился ИИ» → «Ответы клиентам»: правила первых ответов клиентам по бизнесу (выучены на правках и «Не отправлять» людей,
 * или написаны владельцем). Владелец правит текст, убирает (✕) и добавляет своё правило — действует со следующего черновика.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";

export type ReplyLessonDTO = { id: string; rule: string; ownerDirect: boolean; signals: number; hits: number };
export type ReplyBizDTO = {
  business: "polar" | "homestory"; lessons: ReplyLessonDTO[];
  readiness: { total: number; okShare: number; ready: boolean; min: number }; mode: "off" | "approval" | "auto";
};
const BIZ: Record<string, string> = { homestory: "HomeStory", polar: "Polar Recovery Club" };

function Row({ l, isOwner }: { l: ReplyLessonDTO; isOwner: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(l.rule);
  const [busy, setBusy] = useState(false);
  const act = async (body: object, ok: string) => {
    setBusy(true);
    try { await api(`/api/ai/lessons/${l.id}`, { method: "POST", body }); toast.ok(ok); setEdit(false); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3" data-reply-lesson={l.id}>
      {edit ? (
        <form className="flex min-w-0 flex-1 flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void act({ action: "edit", rule: text }, t("aireply.lessons.saved")); }}>
          <input className="input min-h-[44px] min-w-0 flex-1" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} aria-label={t("aireply.lessons.ruleLabel")} autoFocus />
          <button type="submit" className="btn-primary min-h-[44px]" disabled={busy || text.trim().length < 4}>{t("aireply.lessons.save")}</button>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={() => { setEdit(false); setText(l.rule); }}>{t("inbox.common.cancel")}</button>
        </form>
      ) : (
        <div className="min-w-0 flex-1">
          <p className="text-body">{l.rule}</p>
          <p className="mt-0.5 text-small text-muted">
            {[l.ownerDirect ? t("aireply.lessons.byOwner") : t("aireply.lessons.learned", { n: l.signals }), l.hits ? t("aireply.lessons.used", { n: l.hits }) : null].filter(Boolean).join(" · ")}
          </p>
        </div>
      )}
      {isOwner && !edit && (
        <>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setEdit(true)}>{t("aireply.lessons.edit")}</button>
          <button type="button" aria-label={t("autopilot.aiTabs.ubratPravilo")} title={t("autopilot.aiTabs.ubratPravilo")} className="btn-secondary min-h-[44px] min-w-[44px]" disabled={busy}
            onClick={() => void act({ action: "archive" }, t("autopilot.aiTabs.praviloUbrano"))}>✕</button>
        </>
      )}
    </li>
  );
}

function AddRule({ business }: { business: "polar" | "homestory" }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try { await api("/api/ai/lessons/replies", { method: "POST", body: { business, rule: text } }); toast.ok(t("aireply.lessons.added")); setText(""); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <form className="flex flex-wrap gap-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <input className="input min-h-[44px] min-w-0 flex-1" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("aireply.lessons.addPlaceholder")} aria-label={t("aireply.lessons.ruleLabel")} />
      <button type="submit" className="btn-primary min-h-[44px]" disabled={busy || text.trim().length < 4}>{t("aireply.lessons.add")}</button>
    </form>
  );
}

export function ReplyLessonsTab({ items, isOwner }: { items: ReplyBizDTO[]; isOwner: boolean }) {
  return (
    <section aria-label={t("aireply.lessons.title")} className="space-y-4" data-reply-lessons>
      <p className="text-small text-muted">{t("aireply.lessons.intro")}</p>
      {items.map((b) => (
        <div key={b.business}>
          <h2 className="text-h">{BIZ[b.business]} <span className="text-small font-normal text-muted">· {t(`aireply.mode.${b.mode}`)} · {b.readiness.ready
            ? t("aireply.settings.ready") : t("aireply.lessons.readiness", { total: b.readiness.total, min: b.readiness.min, pct: Math.round(b.readiness.okShare * 100) })}</span></h2>
          <ul className="card mt-2 divide-y divide-line">
            {b.lessons.length ? b.lessons.map((l) => <Row key={l.id} l={l} isOwner={isOwner} />) : <li className="px-4 py-3 text-small text-muted">{t("aireply.lessons.empty")}</li>}
            {isOwner && <li><AddRule business={b.business} /></li>}
          </ul>
        </div>
      ))}
    </section>
  );
}
