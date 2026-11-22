/**
 * Блок «Настройка · K из 7» (03-spec §4.6): состояние семи подключений для владельца. Только чтение, секретов не читает.
 * Шаги в консолях Meta/Google делает исполнитель; здесь владелец видит, что дальше и какая кнопка.
 */
import type { Session } from "@/lib/auth";
import { loadConnectionFacts, isLinked } from "@/lib/integrations/status";
import { t as tl } from "@/i18n";

export type SetupStatus = "done" | "todo" | "partial" | "check";
export type SetupRow = {
  key: "ai" | "telegram" | "twofa" | "instagram" | "meta" | "google" | "altegio" | "email";
  title: string;
  gives: string;
  status: SetupStatus;
  note?: string;
  action?: { label: string; href: string };
};

const SETTINGS = "/settings#integrations";

/** Pure: rows from facts (tested without a database). */
export function setupRows(f: {
  ai: boolean; telegram: boolean; twofa: boolean; instagram: boolean;
  metaActive: boolean; metaWrite: boolean; googleApi: boolean; googleData: boolean; altegio: boolean; email: boolean;
}): SetupRow[] {
  return [
    { key: "ai", title: tl("today.setup.iiPodklyuchen"), gives: tl("today.setup.predlozheniyaDaNetVmesto"), status: f.ai ? "done" : "todo", ...(f.ai ? {} : { action: { label: tl("today.setup.podklyuchit"), href: "/autopilot/ai" } }) },
    { key: "telegram", title: tl("today.setup.telegramPrivyazan"), gives: tl("today.setup.resheniyaIFotoS"), status: f.telegram ? "done" : "todo", ...(f.telegram ? {} : { action: { label: tl("today.setup.privyazat"), href: "/settings#telegram" } }) },
    { key: "instagram", title: tl("today.setup.instagramPublikaciya"), gives: tl("today.setup.postyVyhodyatSami"), status: f.instagram ? "done" : "todo", ...(f.instagram ? {} : { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } }) },
    {
      key: "meta", title: tl("common.common.reklamaMeta"), gives: tl("today.setup.rashodIZayavkiKazhdyy"),
      status: f.metaActive && f.metaWrite ? "done" : f.metaActive ? "partial" : "todo",
      ...(f.metaActive && !f.metaWrite ? { note: tl("today.setup.chtenieRabotaetIzmenyatReklamu"), action: { label: tl("common.common.peredatIspolnitelyu"), href: SETTINGS } } : {}),
      ...(!f.metaActive ? { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } } : {}),
    },
    {
      key: "google", title: tl("common.common.reklamaGoogle"), gives: tl("today.setup.rashodIZayavki"),
      status: f.googleApi ? "done" : f.googleData ? "partial" : "todo",
      ...(f.googleData && !f.googleApi ? { note: tl("today.setup.dannyeIzOtchetaApi") } : {}),
      ...(!f.googleData && !f.googleApi ? { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } } : {}),
    },
    { key: "altegio", title: tl("today.setup.zapisiPolarAltegio"), gives: tl("today.setup.vizityIOplaty"), status: f.altegio ? "done" : "todo", ...(f.altegio ? {} : { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } }) },
    { key: "email", title: tl("today.setup.pochtaDlyaPisemKlientam"), gives: tl("today.setup.pismaUhodyatOtVashegoAdresa"), status: f.email ? "done" : "todo", ...(f.email ? {} : { note: tl("today.setup.pokaPismaNeUhodyat"), action: { label: tl("common.common.peredatIspolnitelyu"), href: "/tasks?new=1" } }) },
  ];
}

/** Сколько подключено: «частично» (только чтение, данные отчётом) тоже подключено — у строки остаётся своя пометка, что можно улучшить. */
export const setupDone = (rows: SetupRow[]) => rows.filter((r) => r.status !== "todo").length;

export async function loadSetup(s: Session, now = new Date()): Promise<SetupRow[]> {
  // Один источник статуса подключений: `lib/integrations/status` (его же читают «Настройки» и «Подключения»).
  const f = await loadConnectionFacts(s, now);
  return setupRows({
    ai: f.ai, telegram: f.telegram, twofa: f.twofa, instagram: f.instagram,
    metaActive: isLinked(f.meta), metaWrite: f.meta === "full", googleApi: f.google === "full", googleData: isLinked(f.google),
    altegio: f.altegio, email: f.email,
  });
}
