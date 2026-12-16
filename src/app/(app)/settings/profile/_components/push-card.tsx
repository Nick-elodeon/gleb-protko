"use client";
import { useEffect, useState } from "react";
import { t } from "@/i18n";
import { useToast } from "@/components/ui/toast";
import { SoundToggle } from "@/components/shell/sound-toggle";

type State = "checking" | "unsupported" | "need_install" | "denied" | "off" | "on";

const toKey = (b64: string) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

/** «Включить уведомления на этом телефоне»: web push of new messages and assignments. iPhone needs «На экран Домой» first. */
export function PushCard() {
  const toast = useToast();
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setState(isIos() && !standalone() ? "need_install" : "unsupported"); return; }
      if (isIos() && !standalone()) { setState("need_install"); return; }
      if (Notification.permission === "denied") { setState("denied"); return; }
      const reg = await navigator.serviceWorker.getRegistration("/sw.js").catch(() => undefined);
      const sub = await reg?.pushManager.getSubscription().catch(() => null);
      setState(sub && Notification.permission === "granted" ? "on" : "off");
    })();
  }, []);

  const enable = async () => {
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState(perm === "denied" ? "denied" : "off"); return; }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const k = await (await fetch("/api/push/key", { credentials: "same-origin" })).json() as { publicKey: string };
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(k.publicKey) }));
      const r = await fetch("/api/push/subscribe", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error || "push");
      setState("on"); toast.ok(t("push.card.enabled"));
    } catch (e) { toast.error(e instanceof Error ? e : new Error("push"), t("push.card.failed")); } finally { setBusy(false); }
  };
  const disable = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", { method: "DELETE", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState("off");
    } finally { setBusy(false); }
  };

  return (
    <div className="card space-y-3 p-4" data-testid="push-card">
      <p className="text-body font-semibold">{t("push.card.title")}</p>
      <p className="text-small text-muted">{t("push.card.lead")}</p>
      {state === "need_install" && <p className="rounded-xl bg-stone p-3 text-small" role="note">{t("push.card.iphone")}</p>}
      {state === "unsupported" && <p className="text-small text-muted">{t("push.card.unsupported")}</p>}
      {state === "denied" && <p className="text-small text-bad-text">{t("push.card.denied")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {state === "off" && <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => void enable()}>{t("push.card.enable")}</button>}
        {state === "on" && <><span className="text-small font-semibold text-ok-text">{t("push.card.on")}</span><button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => void disable()}>{t("push.card.disable")}</button></>}
        <SoundToggle />
      </div>
      <p className="text-small text-muted">{t("push.card.privacy")}</p>
    </div>
  );
}
