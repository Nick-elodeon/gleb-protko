/**
 * Честные глаголы по видам (03-spec §4.3): что произойдёт после «Да», до какого времени можно отменить и можно ли вообще.
 * Чистая функция: тесты `describe-verbs`; Telegram (`tgpult/render.ts`) может брать те же строки.
 * Правило: кнопка называет реальный эффект; если вернуть нельзя, это написано до нажатия.
 */
import type { DecisionType } from "@/lib/contracts";
import { KIND_TEXT } from "./kind-text";
import { t as tl } from "@/i18n";

export type VerbCtx = {
  /** Публикация: аккаунт Instagram подключён. */
  instagram?: boolean;
  /** Публикация: когда выйдет («завтра 12:00»), уже по Риге. */
  slotLabel?: string;
  /** Публикация: до какого часа можно отменить («11:59»). */
  cancelUntil?: string;
  /** Реклама: панель может менять кабинет (`ads_management`). */
  adsWrite?: boolean;
  /** Ответ клиенту: есть канал отправки из панели. */
  messageChannel?: boolean;
  /** Кому: «Анне». */
  to?: string;
  /** Сумма, уже отформатированная: «2 300 €». */
  amount?: string;
  /** Получателей рассылки. */
  recipients?: number;
  /** Объект: имя кампании, процесса. */
  name?: string;
  /** Сколько постов в плане. */
  count?: number;
  /** `lab.decision`: что решено по пробе (`scale` | `iterate` | `kill`). */
  decision?: string;
  /** Реклама «Сделайте сами»: в каком кабинете (Google Ads, иначе Ads Manager). */
  cabinet?: "google" | "meta";
};

export type Verbs = {
  type: DecisionType;
  /** Надпись на «Да» (для manual — на главной кнопке-ссылке). */
  yes: string;
  /** Что будет. */
  effect: string;
  /** Отмена: что можно, до какого времени, или «вернуть нельзя». */
  undo: string;
  /** Текст «?» (≤240 знаков). */
  more?: string;
  /** Подпись главной кнопки для `manual`. */
  manualPrimary?: string;
  /** Нельзя вернуть: карточка bad, «Да» просит подтверждения. */
  irreversible?: boolean;
};

const plural = (n: number, a: string, b: string, c: string) => {
  const m = Math.abs(n) % 100, d = m % 10;
  return m > 10 && m < 20 ? c : d === 1 ? a : d >= 2 && d <= 4 ? b : c;
};

export function verbsFor(kind: string, c: VerbCtx = {}): Verbs {
  switch (kind) {
    case "post.publish": {
      if (c.instagram === false) {
        return {
          type: "manual", yes: tl("decisions.verbs.opublikuyteSamiPaketGotov"), manualPrimary: tl("decisions.verbs.skachatPaket"),
          effect: tl("decisions.verbs.instagramNePodklyuchenPanel"),
          undo: tl("decisions.verbs.nichegoNeUydetBez"),
        };
      }
      const when = c.slotLabel ?? tl("decisions.verbs.vBlizhayshiySlot");
      return {
        type: "yesno", yes: tl("decisions.verbs.opublikovatVInstagram", { when }), effect: tl("decisions.verbs.postVyydetVInstagram", { when }),
        undo: c.cancelUntil ? tl("decisions.verbs.otmenitMozhnoDoPosle", { cancelUntil: c.cancelUntil }) : tl("decisions.verbs.otmenitMozhnoDoVyhoda"),
        more: tl("decisions.verbs.posleVyhodaPanelNe"),
        irreversible: true,
      };
    }
    case "content.plan":
      return {
        type: "yesno", yes: c.count ? tl("decisions.verbs.utverditPlanPostNa", { count: c.count }) : tl("decisions.verbs.utverditPlan"),
        effect: tl("decisions.verbs.chernovikiSoberutsyaSami"), undo: tl("decisions.verbs.kazhdyyPostSprositOtdelno"),
      };
    case "message.send":
      return {
        type: "manual", yes: tl("decisions.verbs.utverditTekstOtveta", { to: c.to ? ` ${c.to}` : "" }), manualPrimary: tl("decisions.verbs.skopirovatIOtkryt"),
        effect: tl("decisions.verbs.tekstZapisanKlientuOn"), undo: tl("decisions.verbs.otpraviteVySkopiruyteTekst"),
      };
    case "inbox.first_reply":
      return c.messageChannel === false
        ? { type: "manual", yes: tl("aireply.verbs.copyYes"), manualPrimary: tl("decisions.verbs.skopirovatIOtkryt"), effect: tl("aireply.verbs.copyEffect"), undo: tl("aireply.verbs.copyUndo") }
        : { type: "yesno", yes: tl("aireply.verbs.sendYes"), effect: tl("aireply.verbs.sendEffect"), undo: tl("decisions.common.otpravlennoeVernutNelzya"), irreversible: true };
    case "quote.send":
      return {
        type: "yesno", yes: tl("decisions.verbs.otpravitKpKlientu", { amount: c.amount ? tl("decisions.verbs.na", { amount: c.amount }) : "" }), effect: tl("decisions.verbs.klientPoluchitPismoSo"), undo: tl("decisions.common.otpravlennoeVernutNelzya"),
        irreversible: true,
      };
    case "campaign.send":
      return {
        type: "yesno", yes: c.recipients ? tl("decisions.verbs.otpravitRassylkuKlientu", { recipients: c.recipients }) : tl("decisions.verbs.otpravitRassylku"),
        effect: tl("decisions.verbs.vsePoluchateliPoluchatTekst"), undo: tl("decisions.common.otpravlennoeVernutNelzya"), irreversible: true,
      };
    case "quote.draft":
      return { type: "yesno", yes: tl("decisions.verbs.sozdatChernovikKp"), effect: tl("decisions.verbs.vZakazePoyavitsyaChernovik"), undo: tl("decisions.verbs.klientuNichegoNeUydet") };
    case "lab.decision": {
      const n = c.name ? ` «${c.name}»` : "";
      if (c.decision === "kill") return { type: "yesno", yes: tl("decisions.verbs.ubrat", { n }), effect: tl("decisions.verbs.podhodUydetIzPlana"), undo: tl("decisions.verbs.vernutMozhnoVRazdele") };
      if (c.decision === "iterate") return { type: "yesno", yes: tl("decisions.verbs.dorabotat", { n }), effect: tl("decisions.verbs.podhodVernetsyaVRabotu"), undo: tl("decisions.verbs.vernutMozhnoVRazdele") };
      return { type: "yesno", yes: c.name ? tl("decisions.verbs.ostavitVezde", { name: c.name }) : tl("decisions.verbs.ostavitVezde2"), effect: tl("decisions.verbs.podhodStanetOsnovnym"), undo: tl("decisions.verbs.vernutMozhnoVRazdele") };
    }
    case "rule.level_change":
      return { type: "yesno", yes: c.name ? tl("decisions.verbs.razreshitIiBezVashego", { name: c.name }) : tl("decisions.verbs.razreshitIiBezVashego2"), effect: tl("decisions.verbs.iiNachnetDelatEto"), undo: tl("decisions.verbs.vernutSprashivatMozhnoV") };
    case "month.close":
      return { type: "yesno", yes: c.name ? tl("decisions.verbs.zakryt", { name: c.name }) : tl("decisions.verbs.zakrytMesyac"), effect: tl("decisions.verbs.cifryMesyacaZafiksiruyutsya"), undo: tl("decisions.common.vernutNelzya"), irreversible: true };
    // round 7: deleting old data is irreversible: never a dark main button, «Да» asks first (the card says «вернуть нельзя» before the press)
    case "data.retention":
      return { type: "yesno", yes: KIND_TEXT["data.retention"]!.yes, effect: KIND_TEXT["data.retention"]!.effect, undo: tl("decisions.common.vernutNelzya"), irreversible: true };
    case "data.delete":
      return { type: "yesno", yes: tl("decisions.verbs.udalitDannyeKlientaPo"), effect: tl("decisions.verbs.dannyeKlientaBudutUdaleny"), undo: tl("decisions.common.vernutNelzya"), irreversible: true };
    default:
      break;
  }
  if (/^ads\./.test(kind) && !KIND_TEXT[kind]) {
    const what = c.name ? `«${c.name}»` : tl("decisions.verbs.obekt");
    const where = c.cabinet === "google" ? "Google Ads" : "Ads Manager";
    if (!c.adsWrite) {
      const pause = kind === "ads.pause";
      return {
        type: "manual", yes: pause ? tl("decisions.verbs.postavteNaPauzuV", { what, where }) : tl("decisions.verbs.sdelayteV", { where, what }), manualPrimary: tl("decisions.verbs.otkryt", { where }),
        effect: c.cabinet === "google" ? tl("decisions.verbs.vKabinetNeOtpravitsya") : tl("decisions.verbs.vKabinetNeOtpravitsya2"),
        undo: tl("decisions.verbs.sdelayteVINazhmite", { where }),
        more: tl("decisions.verbs.chtobyPanelMenyalaReklamu"),
      };
    }
    return { type: "yesno", yes: tl("decisions.verbs.vypolnitVReklamnomKabinete", { what }), effect: tl("decisions.verbs.izmenenieUydetVReklamnyy"), undo: tl("decisions.verbs.vernutMozhnoVTap") };
  }
  const t = KIND_TEXT[kind];
  if (t) return { type: "yesno", yes: t.yes, effect: t.effect, undo: t.undo };
  return { type: "yesno", yes: tl("decisions.verbs.utverdit"), effect: tl("decisions.verbs.predlozhenieBudetVypolneno"), undo: tl("decisions.common.chtoMozhnoOtmenitNapisano") };
}
