"use client";
/**
 * «Выложить» на экране «Видео»: одно окно — сети галочками (подключённые отмечены, неподключённые не нажать), подпись (уже написана по
 * речи в видео, если помощник подключён), время («Сейчас», ближайший слот или своё) и ОДНА кнопка. Публикует только нажатие человека:
 * дальше идёт обычный путь поста (создать → подготовить → одобрить → выпустить). Нет права одобрять — окно честно говорит, где
 * ролик ждёт решения, и не обещает публикации.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { ModalSheet } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { fmtDateTime } from "@/components/ui/datetime";
import { api, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";
import { approveBody, type When } from "@/lib/video-editor/video-screen";
import type { PublishInfo } from "@/lib/video-editor/video-publish";

type Biz = "polar" | "homestory";
type CaptionAnswer = { caption: string; why: "ok" | "no_ai" | "no_speech" | "failed" };
type PostState = { postId: string; status: string; ready: boolean; error: string | null; scheduledAt: string | null };
type Done = { kind: "now" | "at" | "wait"; postId: string; at?: string; blocked?: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const NAME = () => ({ instagram: t("video.screen.pub.ig"), facebook: t("video.screen.pub.fb") });

export function PublishSheet({ open, onClose, business, assetId, projectId, sourceAssetId }: {
  open: boolean; onClose: () => void; business: Biz; assetId: string; projectId?: string; sourceAssetId?: string;
}) {
  const [info, setInfo] = useState<PublishInfo | null>(null);
  const [infoErr, setInfoErr] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [caption, setCaption] = useState("");
  const [capState, setCapState] = useState<"loading" | CaptionAnswer["why"]>("loading");
  const touched = useRef(false);
  const [when, setWhen] = useState<When>({ kind: "slot" });
  const [busy, setBusy] = useState<"" | "prepare" | "send">("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);

  // what the window needs: connected networks, rights, the slot — and the caption, written while the person looks at the window
  useEffect(() => {
    if (!open) return;
    let live = true;
    setInfo(null); setInfoErr(""); setDone(null); setErr(""); setBusy(""); setCapState("loading"); touched.current = false;
    void api<PublishInfo>(`/api/video/publish?what=info&business=${business}`).then((i) => {
      if (!live) return;
      setInfo(i);
      setPicked(i.networks.filter((n) => n.connected).map((n) => n.id));
      setWhen(i.slot ? { kind: "slot" } : { kind: "custom", iso: null });
    }, (e) => { if (live) setInfoErr(t("video.screen.pub.infoFailed", { why: errorMessage(e) })); });
    const q = new URLSearchParams({ what: "caption", business, ...(projectId ? { projectId } : sourceAssetId ? { sourceAssetId } : {}) });
    void api<CaptionAnswer>(`/api/video/publish?${q}`).then((c) => {
      if (!live) return;
      setCapState(c.why);
      if (c.caption && !touched.current) setCaption(c.caption);
    }, () => { if (live) setCapState("failed"); });
    return () => { live = false; };
  }, [open, business, projectId, sourceAssetId]);

  const slotText = info?.slot ? fmtDateTime(info.slot) : "";
  const noneConnected = !!info && !info.networks.some((n) => n.connected);
  const check = useMemo(() => approveBody(when, picked, new Date(), info?.minLeadMin ?? 10), [when, picked, info?.minLeadMin]);
  const problem = !check.ok ? check.why : null;

  const confirmLabel = !info ? t("video.screen.pub.confirmNow")
    : !info.canDecide ? t("video.screen.pub.confirmSend")
    : when.kind === "now" ? t("video.screen.pub.confirmNow")
    : when.kind === "slot" ? t("video.screen.pub.confirmAt", { when: slotText })
    : when.iso ? t("video.screen.pub.confirmAt", { when: fmtDateTime(when.iso) }) : t("video.screen.pub.confirmCustom");

  async function go() {
    if (!info || !check.ok) { if (problem) setErr(problem === "noPlatform" ? t("video.screen.pub.err.noPlatform") : problem === "noTime" ? t("video.screen.pub.err.noTime") : t("video.screen.pub.err.tooSoon", { min: info?.minLeadMin ?? 10 })); return; }
    setErr(""); setBusy("prepare");
    try {
      const { postId } = await api<{ postId: string }>("/api/video/publish", { method: "POST", body: { business, assetId, caption } });
      // the existing render job makes the post ready (loudness, cover); the person waits here, the post is safe on the server
      let st: PostState | null = null;
      for (let i = 0; i < 240; i++) {
        st = await api<PostState>(`/api/video/publish?what=post&id=${postId}`).catch(() => null);
        if (st?.error) throw new Error(t("video.screen.pub.renderFailed", { why: st.error }));
        if (st?.ready) break;
        await sleep(2500);
      }
      if (!st?.ready) { setDone({ kind: "wait", postId, blocked: t("video.screen.pub.timeout") }); return; }
      if (!info.canDecide) {
        // only a planned time travels with the post, the card in «Решения» shows it; channels and the final decision are the approver's
        if (when.kind === "custom" && when.iso) await api(`/api/posts/${postId}`, { method: "PATCH", body: { scheduledAt: when.iso } }).catch(() => undefined);
        setDone({ kind: "wait", postId });
        return;
      }
      setBusy("send");
      const r = await api<{ at: string; future: boolean; deliveries: number }>(`/api/posts/${postId}`, { method: "POST", body: check.body });
      setDone({ kind: r.future ? "at" : "now", postId, at: r.at });
    } catch (e) { setErr(e instanceof Error && !("status" in e) ? e.message : errorMessage(e)); }
    finally { setBusy(""); }
  }

  const names = NAME();
  return (
    <ModalSheet open={open} onClose={onClose} title={t("video.screen.pub.title")}
      footer={done ? (
        <>
          <Link href={`/content/posts/${done.postId}`} className="btn-ghost min-h-[48px]" data-testid="pub-open-post">{t("video.screen.pub.openPost")}</Link>
          <button type="button" className="btn-primary min-h-[48px]" onClick={onClose} data-testid="pub-close">{t("video.screen.pub.close")}</button>
        </>
      ) : (
        <>
          <button type="button" className="btn-ghost min-h-[48px]" onClick={onClose} disabled={!!busy}>{t("video.screen.pub.cancel")}</button>
          <button type="button" className="btn-primary min-h-[48px] min-w-[10rem] flex-1 sm:flex-none" onClick={() => void go()} disabled={!info || !!busy || noneConnected} data-testid="pub-confirm">
            {busy === "prepare" ? t("video.screen.pub.preparing") : busy === "send" ? t("video.screen.pub.sending") : confirmLabel}
          </button>
        </>
      )}>
      <div className="space-y-5" data-testid="publish-sheet">
        {infoErr && <p role="alert" className="text-small text-bad-text">{infoErr}</p>}
        {done ? (
          <div role="status" className="rounded-xl bg-ok/10 p-4 text-body text-ok-text" data-testid="pub-done">
            {done.kind === "now" && t("video.screen.pub.doneNow")}
            {done.kind === "at" && t("video.screen.pub.doneAt", { when: fmtDateTime(done.at) })}
            {done.kind === "wait" && (done.blocked ?? t("video.screen.pub.doneWait"))}
          </div>
        ) : !info && !infoErr ? (
          <div className="space-y-3" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-xl bg-stone" />)}</div>
        ) : info && (
          <>
            <fieldset>
              <legend className="label">{t("video.screen.pub.platforms")}</legend>
              <div className="space-y-2">
                {info.networks.map((n) => (
                  <label key={n.id} className={clsx("flex min-h-[52px] items-center gap-3 rounded-xl border px-4 py-2", n.connected ? "cursor-pointer border-line bg-white" : "border-line bg-stone/60 text-muted")}>
                    <input type="checkbox" className="h-5 w-5 accent-primary" disabled={!n.connected} checked={picked.includes(n.id)} data-testid={`pub-net-${n.id}`}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...p, n.id] : p.filter((x) => x !== n.id)))} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{names[n.id]}</span>
                      <span className="block text-small text-muted">{n.connected ? n.handle ?? "" : t("video.screen.pub.notConnected")}</span>
                    </span>
                  </label>
                ))}
              </div>
              {noneConnected && <p className="mt-2 text-small text-warn-text" data-testid="pub-none">{t("video.screen.pub.noneConnected")} <Link href="/settings/integrations" className="link">{t("video.screen.pub.connect")}</Link></p>}
            </fieldset>

            <div>
              <label htmlFor="pub-caption" className="label">{t("video.screen.pub.caption")}</label>
              {capState === "loading" && !caption ? <div className="h-28 animate-pulse rounded-xl bg-stone" aria-busy="true" /> : (
                <textarea id="pub-caption" className="input min-h-[7rem]" rows={5} maxLength={2200} value={caption} data-testid="pub-caption"
                  onChange={(e) => { touched.current = true; setCaption(e.target.value); }} />
              )}
              <p className="mt-1 text-small text-muted" data-testid="pub-caption-note">
                {capState === "loading" ? t("video.screen.pub.captionLoading")
                  : capState === "ok" ? t("video.screen.pub.captionOk")
                  : capState === "no_ai" ? t("video.screen.pub.captionNoAi")
                  : capState === "no_speech" ? t("video.screen.pub.captionNoSpeech")
                  : t("video.screen.pub.captionFailed")}
              </p>
            </div>

            <fieldset>
              <legend className="label">{t("video.screen.pub.when")}</legend>
              <div className="grid gap-2" role="radiogroup">
                {info.slot ? (
                  <Choice id="slot" checked={when.kind === "slot"} onPick={() => setWhen({ kind: "slot" })} label={t("video.screen.pub.slot", { when: slotText })} />
                ) : (
                  <p className="text-small text-warn-text" data-testid="pub-no-slot">{t("video.screen.pub.noSlot", { why: info.slotNote ?? t("video.screen.pub.noSlotWhy") })}{" "}
                    <button type="button" className="link font-semibold" onClick={() => setWhen({ kind: "custom", iso: null })} data-testid="pub-no-slot-pick">{t("video.screen.pub.noSlotPick")}</button>{" · "}
                    <Link href="/settings/schedule" className="link font-semibold">{t("video.screen.pub.noSlotSchedule")}</Link></p>
                )}
                <Choice id="now" checked={when.kind === "now"} onPick={() => setWhen({ kind: "now" })} label={t("video.screen.pub.now")} />
                <Choice id="custom" checked={when.kind === "custom"} onPick={() => setWhen((w) => (w.kind === "custom" ? w : { kind: "custom", iso: null }))} label={t("video.screen.pub.custom")} />
                {when.kind === "custom" && (
                  <div className="pl-1"><DateTimeField value={when.iso} onChange={(iso) => setWhen({ kind: "custom", iso })} hint={false} />
                    <p className="mt-1 text-small text-muted">{t("video.screen.pub.customHint", { min: info.minLeadMin })}</p></div>
                )}
              </div>
            </fieldset>

            {!info.canDecide && <p className="rounded-xl bg-stone p-3 text-small" data-testid="pub-cant-decide">{t("video.screen.pub.cantDecide")} <Link href="/decisions" className="link font-semibold">{t("video.screen.pub.cantDecideOpen")}</Link></p>}
            {err && <p role="alert" className="text-small text-bad-text" data-testid="pub-error">{err}</p>}
          </>
        )}
      </div>
    </ModalSheet>
  );
}

function Choice({ id, checked, onPick, label }: { id: string; checked: boolean; onPick: () => void; label: string }) {
  return (
    <label className={clsx("flex min-h-[48px] cursor-pointer items-center gap-3 rounded-xl border px-4 py-2", checked ? "border-primary bg-primary/5" : "border-line bg-white")}>
      <input type="radio" name="pub-when" className="h-5 w-5 accent-primary" checked={checked} onChange={onPick} data-testid={`pub-when-${id}`} />
      <span className="font-semibold">{label}</span>
    </label>
  );
}
