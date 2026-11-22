/**
 * «Что дальше» клиента (SPEC §3.7), детерминированно: долг → «Напомнить»; Polar-клиент не был дольше 1,5× своего интервала →
 * «Пригласить вернуться»; Polar-клиент без следующей записи → «+ Запись»; иначе — спокойная ситуация без главной кнопки.
 */
import { t as tl, intlLocale } from "@/i18n";
export type ContactStepKey = "remind_debt" | "overdue_task" | "winback" | "book_next" | "reply" | "none";
export type ContactStep = { key: ContactStepKey; situation: string; label?: string; why?: string };

const DAY = 86_400_000;

/** Личный интервал между визитами, дни (медиана промежутков; меньше двух визитов — null). */
export function visitInterval(visits: Date[]): number | null {
  const t = visits.map((d) => d.getTime()).sort((a, b) => a - b);
  if (t.length < 2) return null;
  const gaps = t.slice(1).map((x, i) => (x - t[i]) / DAY).sort((a, b) => a - b);
  const m = gaps[Math.floor(gaps.length / 2)];
  return Math.max(1, Math.round(m));
}

export function contactNextStep(i: {
  debtCents: number; debtOrderNo?: number | null; polar: boolean; attended: Date[]; nextBookingAt: Date | null; unreadConversation?: boolean; now: Date;
  /** Самая старая просроченная открытая задача по клиенту: «Срочных дел нет» при ней не пишется (аудит w6). */
  overdueTask?: { title: string; dueAt: Date } | null;
}): ContactStep {
  const eur = (c: number) => `${Math.round(c / 100).toLocaleString(intlLocale()).replace(/ /g, " ")} €`;
  if (i.debtCents > 0) return { key: "remind_debt", situation: tl("clients.contactNextStep.dolg", { debtCents: eur(i.debtCents), debtOrderNo: i.debtOrderNo ? tl("clients.contactNextStep.poZakazu", { debtOrderNo: i.debtOrderNo }) : "" }), label: tl("common.common.napomnit"), why: tl("clients.contactNextStep.summaZakazaBolshePoluchennyh") };
  if (i.overdueTask) return { key: "overdue_task", situation: tl("clients.dealSync.overdueTask", { title: i.overdueTask.title }), label: tl("clients.dealSync.openTask"), why: tl("clients.dealSync.overdueTaskWhy") };
  if (i.unreadConversation) return { key: "reply", situation: tl("clients.contactNextStep.klientNapisalOtvetaEsche"), label: tl("clients.contactNextStep.otvetit"), why: tl("clients.contactNextStep.vDialogeEstNeprochitannye") };
  if (i.polar && !i.nextBookingAt) {
    const last = i.attended.length ? Math.max(...i.attended.map((d) => d.getTime())) : null;
    const interval = visitInterval(i.attended);
    if (last !== null && interval !== null) {
      const since = Math.floor((i.now.getTime() - last) / DAY);
      if (since > interval * 1.5) return { key: "winback", situation: tl("clients.contactNextStep.neBylADn", { since, interval }), label: tl("clients.contactNextStep.priglasitVernutsya"), why: tl("clients.contactNextStep.pauzaBolshePolutoraObychnyh") };
    }
    if (last !== null) return { key: "book_next", situation: tl("clients.contactNextStep.sleduyuscheyZapisiNet"), label: tl("common.common.zapisat"), why: tl("clients.contactNextStep.postoyannymGostyamUdobneeKogda") };
  }
  if (i.nextBookingAt) return { key: "none", situation: tl("clients.contactNextStep.sleduyuschiyVizitUzheV") };
  return { key: "none", situation: tl("clients.contactNextStep.srochnyhDelPoKlientu") };
}
