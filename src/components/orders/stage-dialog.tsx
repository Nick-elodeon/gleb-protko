"use client";
import { useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { waHref } from "@/components/ui/contact-link";
import { Icon } from "@/components/ui";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import { t } from "@/i18n";

type Preview = { text: string | null; label: string; allowed: boolean; reason: string | null; warnings: string[]; debtCents: number; channelReady: boolean; phone: string | null };
type State = { orderId: string; stage: string; label: string; p: Preview; text: string };
export type StageExtra = Record<string, unknown>;

/**
 * Перед сменой этапа: предпросмотр текста клиенту и предупреждения (остаток, нет предоплаты).
 * Без подключённого канала сообщение не «уходит»: его копируют/открывают в WhatsApp и отмечают «отправлено вручную».
 * Отмена заказа всегда спрашивает подтверждение.
 */
export function useStageDialog() {
  const [state, setState] = useState<State | null>(null);
  const [copied, setCopied] = useState(false);
  const resolver = useRef<(v: StageExtra | null) => void>(() => {});
  const toast = useToast();

  const ask = async (orderId: string, stage: string, label: string): Promise<StageExtra | null> => {
    let p: Preview;
    try { p = await api<Preview>(`/api/orders/${orderId}?stage=${stage}`); }
    catch (e) { toast.error(e); return null; }
    if (p.allowed && !p.text && p.warnings.length === 0 && stage !== "cancelled") return {}; // нечего показывать: просто переносим
    setCopied(false);
    setState({ orderId, stage, label, p, text: p.text ?? "" });
    return new Promise<StageExtra | null>((res) => { resolver.current = res; });
  };
  const close = (v: StageExtra | null) => { resolver.current(v); setState(null); };

  let dialog = null;
  if (state) {
    const { p, stage } = state;
    const cancel = stage === "cancelled";
    const hasText = !!p.text;
    const text = state.text.trim();
    const wa = waHref(p.phone, text);
    dialog = (
      <Dialog open onClose={() => close(null)} size="md" persistent
        title={cancel ? t("orders.stageDialog.otmenitZakaz") : t("orders.stageDialog.perevestiZakazNaEtap", { label: state.label })}
        description={!p.allowed ? undefined : cancel ? t("orders.stageDialog.zakazUydetIzSpiska") : hasText ? t("orders.stageDialog.soobschenieKlientuOtpravteSami") : undefined}
        footer={!p.allowed ? <button className="btn-primary" onClick={() => close(null)}>{t("orders.stageDialog.ponyatno")}</button> : (
          <>
            <button className="btn-quiet" onClick={() => close(null)}>{cancel ? t("orders.common.neOtmenyat") : t("common.common.otmena")}</button>
            {cancel ? <button className="btn-danger" data-autofocus onClick={() => close({})}>{t("orders.stageDialog.daOtmenitZakaz")}</button> : hasText ? (
              <>
                <button className="btn-ghost" onClick={() => close({})}>{t("orders.stageDialog.pereytiBezSoobscheniya")}</button>
                <button className="btn-primary" disabled={!text} onClick={async () => { try { await navigator.clipboard.writeText(text); } catch { /* буфер недоступен: текст остаётся в поле */ } close({ manual: { how: "copied", text } }); }}>{t("orders.stageDialog.skopirovatTekstIPereyti")}</button>
                <button className="btn-ghost" disabled={!text} onClick={() => close({ manual: { how: "sent", text } })}>{t("orders.stageDialog.uzheOtpravilPereyti")}</button>
              </>
            ) : <button className="btn-primary" data-autofocus onClick={() => close({})}>{t("orders.stageDialog.pereyti")}</button>}
          </>
        )}>
        {!p.allowed ? <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm text-ink">{p.reason}</p> : (
          <div className="space-y-3">
            {p.warnings.map((w, i) => (
              <p key={i} className="flex gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm text-ink"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-warn-text" />{w}</p>
            ))}
            {hasText && (
              <>
                <label className="block"><span className="label">{t("orders.stageDialog.soobschenieKlientu")}</span>
                  <textarea rows={4} className="input" value={state.text} onChange={(e) => setState({ ...state, text: e.target.value })} />
                </label>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {wa ? <a className="btn-ghost min-h-[44px]" href={wa} target="_blank" rel="noopener noreferrer"><Icon name="whatsapp" className="h-4 w-4" />{t("orders.stageDialog.otkrytVWhatsappS")}</a>
                    : <span className="text-muted">{t("orders.stageDialog.uKlientaNetPrigodnogo")}</span>}
                  <button type="button" className="btn-quiet min-h-[44px]" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopied(true); } catch { toast.show({ text: t("orders.stageDialog.brauzerNeDalDostup"), tone: "bad" }); } }}>{copied ? t("orders.stageDialog.skopirovano") : t("common.common.tolkoSkopirovat")}</button>
                </div>
                {p.channelReady && <button className="btn-quiet text-primary" disabled={!text} onClick={() => close({ notify: true, text })}>{t("orders.stageDialog.kanalPodklyuchenOtpravitIz")}</button>}
              </>
            )}
            {p.debtCents > 0 && stage !== "cancelled" && !p.warnings.length && <p className="text-sm text-muted">{t("orders.stageDialog.ostatokPoZakazu", { debtCents: fmtMoney(p.debtCents, { decimals: "always" }) })}</p>}
          </div>
        )}
      </Dialog>
    );
  }
  return { ask, dialog };
}
