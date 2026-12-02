/**
 * Human words for every approval kind (acceptance defect 2): no raw `task.stuck` anywhere on a card. Pure, no imports of the registry.
 * `label` = the topic chip; `yes` = the verb on the «Да» button when `verbsFor` has no special case; `effect` / `undo` = the «Что будет» lines.
 */
import { t as tl } from "@/i18n";
export type KindText = { label: string; yes: string; effect: string; undo: string };

export const KIND_TEXT: Record<string, KindText> = {
  "task.stuck": { get label() { return tl("decisions.kindText.zastryavshayaZadacha"); }, get yes() { return tl("decisions.kindText.peredatZadachuDalshe"); }, get effect() { return tl("decisions.kindText.zadachaPoluchitNovogoIspolnitelya"); }, get undo() { return tl("decisions.kindText.ispolnitelyaISrokMozhno"); } },
  "task.assign": { get label() { return tl("decisions.kindText.zadachaKomande"); }, get yes() { return tl("decisions.kindText.poruchitZadachu"); }, get effect() { return tl("decisions.kindText.zadachaPoyavitsyaUSotrudnika"); }, get undo() { return tl("decisions.kindText.zadachuMozhnoPerenaznachitIli"); } },
  "idea.plan": { get label() { return tl("decisions.kindText.ideyaVPlan"); }, get yes() { return tl("decisions.kindText.dobavitIdeyuVPlan"); }, get effect() { return tl("decisions.kindText.ideyaPopadetVKontent"); }, get undo() { return tl("decisions.kindText.izPlanaIdeyuMozhno"); } },
  "content.lesson": { get label() { return tl("decisions.kindText.urokDizayna"); }, get yes() { return tl("decisions.kindText.vklyuchitUrok"); }, get effect() { return tl("decisions.kindText.iiBudetUchityvatEtot"); }, get undo() { return tl("decisions.kindText.urokMozhnoVyklyuchitV"); } },
  "ai.lesson": { get label() { return tl("decisions.kindText.urokDlyaIi"); }, get yes() { return tl("decisions.kindText.zapomnitUrok"); }, get effect() { return tl("decisions.kindText.iiBudetUchityvatEtot2"); }, get undo() { return tl("decisions.kindText.urokMozhnoUbratV"); } },
  "content.connect": { get label() { return tl("decisions.kindText.podklyuchenieAkkaunta"); }, get yes() { return tl("decisions.kindText.podklyuchitAkkaunt"); }, get effect() { return tl("decisions.kindText.akkauntSocsetiPodklyuchitsyaK"); }, get undo() { return tl("decisions.kindText.otklyuchitMozhnoVNastroykah"); } },
  "ads.hypothesis": { get label() { return tl("decisions.kindText.ideyaPoReklame"); }, get yes() { return tl("decisions.kindText.peredatVLaboratoriyu"); }, get effect() { return tl("decisions.kindText.ideyaPopadetVLaboratoriyu"); }, get undo() { return tl("decisions.kindText.izLaboratoriiIdeyuMozhno"); } },
  "lab.hypotheses": { get label() { return tl("decisions.kindText.gipoteza"); }, get yes() { return tl("decisions.kindText.prinyatGipotezu"); }, get effect() { return tl("decisions.kindText.gipotezaPoydetVProverku"); }, get undo() { return tl("decisions.kindText.proverkuMozhnoOstanovitV"); } },
  "lab.launch": { get label() { return tl("decisions.kindText.zapuskTesta"); }, get yes() { return tl("decisions.kindText.zapustitTest"); }, get effect() { return tl("decisions.kindText.testNachnetsyaIMozhet"); }, get undo() { return tl("decisions.kindText.testMozhnoOstanovitV"); } },
  "lab.report": { get label() { return tl("decisions.kindText.itogTesta"); }, get yes() { return tl("decisions.kindText.prinyatItogTesta"); }, get effect() { return tl("decisions.kindText.itogTestaSohranitsya"); }, get undo() { return tl("decisions.kindText.itogMozhnoPeresmotretV"); } },
  "ai.apply": { get label() { return tl("decisions.kindText.predlozhenieIi"); }, get yes() { return tl("decisions.kindText.primenitPredlozhenieIi"); }, get effect() { return tl("decisions.kindText.predlozhenieBudetPrimeneno"); }, get undo() { return tl("decisions.common.chtoMozhnoOtmenitNapisano"); } },
  "outbox.send": { get label() { return tl("decisions.kindText.soobschenieKlientu"); }, get yes() { return tl("decisions.kindText.otpravitKlientu"); }, get effect() { return tl("decisions.kindText.klientPoluchitSoobschenie"); }, get undo() { return tl("decisions.common.otpravlennoeVernutNelzya"); } },
  "discount": { get label() { return tl("decisions.kindText.skidka"); }, get yes() { return tl("decisions.kindText.utverditSkidku"); }, get effect() { return tl("decisions.kindText.skidkaPopadetVKp"); }, get undo() { return tl("decisions.kindText.skidkuMozhnoUbratPoka"); } },
  "expense": { get label() { return tl("common.common.rashod"); }, get yes() { return tl("decisions.kindText.utverditRashod"); }, get effect() { return tl("decisions.kindText.rashodPopadetVUchet"); }, get undo() { return tl("decisions.kindText.rashodMozhnoIspravitV"); } },
  "refund": { get label() { return tl("decisions.kindText.vozvrat"); }, get yes() { return tl("decisions.kindText.odobritVozvrat"); }, get effect() { return tl("decisions.kindText.vozvratBudetZapisan"); }, get undo() { return tl("decisions.kindText.vernutReshenieMozhnoV"); } },
  "data.retention": { get label() { return tl("decisions.kindText.srokiHraneniyaDannyh"); }, get yes() { return tl("decisions.kindText.udalitStaryeDannye"); }, get effect() { return tl("decisions.kindText.staryeDannyeBudutUdaleny"); }, get undo() { return tl("decisions.common.vernutNelzya"); } },
  "ads.emergency_stop": { get label() { return tl("decisions.kindText.avariynyyStopReklamy"); }, get yes() { return tl("decisions.kindText.snyatStopIVozobnovit"); }, get effect() { return tl("decisions.kindText.reklamaSnovaNachnetTratit"); }, get undo() { return tl("decisions.kindText.ostanovitMozhnoSnovaV"); } },
  "ads.ip_exclude": { get label() { return tl("decisions.kindText.isklyuchenieAdresa"); }, get yes() { return tl("decisions.kindText.isklyuchitAdres"); }, get effect() { return tl("decisions.kindText.pokazReklamySEtogo"); }, get undo() { return tl("decisions.kindText.isklyuchenieMozhnoSnyatV"); } },
  "consent.unsubscribe": { get label() { return tl("decisions.kindText.ostanovkaAvtosoobscheniy"); }, get yes() { return tl("decisions.kindText.ostanovitAvtosoobscheniya"); }, get effect() { return tl("decisions.kindText.avtosoobscheniyaKlientuOstanovyatsya"); }, get undo() { return tl("decisions.kindText.snovaRazreshitMozhnoV"); } },
  "ads.autopause_confirm": { get label() { return tl("decisions.kindText.reklamaNaPauze"); }, get yes() { return tl("decisions.kindText.ostavitNaPauze"); }, get effect() { return tl("decisions.kindText.obyavlenieOstanetsyaNaPauze"); }, get undo() { return tl("decisions.kindText.vklyuchitMozhnoVAds"); } },
  "ads.create": { get label() { return tl("decisions.kindText.sozdatReklamuNaPauze"); }, get yes() { return tl("decisions.kindText.sozdatVKabineteNaPauze"); }, get effect() { return tl("decisions.kindText.vKabinetePoyavitsyaKampaniyaNaPauze"); }, get undo() { return tl("decisions.kindText.kampaniyuNaPauzeMozhnoUdalit"); } },
  "ads.launch": { get label() { return tl("decisions.kindText.zapuskReklamy"); }, get yes() { return tl("decisions.kindText.zapustitReklamu"); }, get effect() { return tl("decisions.kindText.reklamaNachnetTratitDoPotolka"); }, get undo() { return tl("decisions.kindText.postavitNaPauzuMozhnoVPaneli"); } },
};

const ADS_LABEL: Record<string, string> = { get pause() { return tl("decisions.kindText.pauzaVReklame"); }, get resume() { return tl("decisions.kindText.vklyuchitReklamu"); }, get budget() { return tl("decisions.kindText.byudzhetReklamy"); }, get negative() { return tl("decisions.kindText.minusSlovo"); }, get keyword() { return tl("decisions.kindText.pauzaKlyuchevogoSlova"); }, get revert() { return tl("decisions.kindText.vernutKakBylo"); } };

/** Never returns the raw key: unknown `domain.action` becomes «Предложение». */
export function kindLabel(kind: string): string {
  if (KIND_TEXT[kind]) return KIND_TEXT[kind].label;
  const m = /^ads\.(\w+)$/.exec(kind);
  if (m && ADS_LABEL[m[1]]) return ADS_LABEL[m[1]];
  if (/^(ads|mkt)\./.test(kind)) return tl("common.common.reklama");
  return tl("decisions.kindText.predlozhenie");
}

/** A title that looks like a key (`task.stuck`) or has no Cyrillic at all is replaced by the label of the kind. */
export function safeTitle(kind: string, title: string): string {
  const t = title.trim();
  if (!t || /(^|\s)[a-z]+\.[a-z_]+(\s|$)/i.test(t) || !/[А-Яа-яЁё]/.test(t)) return kindLabel(kind);
  return t;
}
