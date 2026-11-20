import Link from "next/link";
import { desc } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { db, schema } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { PageHeader } from "@/components/ui";
import { RequestForm, RequestStatus, RetentionSettings } from "@/components/data/privacy-panels";
import { listDataRequests } from "@/lib/data/requests";
import { listRetentionReports, reportContacts } from "@/lib/data/retention";
import { REQUEST_KIND_LABEL } from "@/lib/data/entity-defs";
import { normalizeRetention } from "@/lib/data/retention-config";
import { dm } from "@/lib/time";

export const dynamic = "force-dynamic";
const STATUS: Record<string, string> = { received: "получен", in_progress: "в работе", done: "выполнен", rejected: "отклонён" };
const RSTATUS: Record<string, string> = { empty: "пусто", pending: "ждёт решения", approved: "утверждён", executed: "выполнен", rejected: "отклонён", expired: "истёк" };
const RULE: Record<string, string> = { conversations: "переписка", leads: "неактивный лид", waivers: "анкета здоровья" };

export default async function Privacy() {
  const s = await getSession();
  const head = <PageHeader title="Запросы клиентов и сроки хранения" back={{ href: "/settings/data", label: "Данные" }} />;
  if (!s || !can(s, "data.manage")) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">Раздел доступен только владельцу: в нём личные данные клиентов.</div></div>;
  const flags = await loadFeatureFlags();
  const now = new Date();
  const [requests, reports, cfg, contacts] = await Promise.all([
    listDataRequests(now), listRetentionReports(5), getSetting("data.retention"),
    db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).orderBy(desc(schema.contacts.lastActivityAt)).limit(200),
  ]);
  const names = await reportContacts(reports.flatMap((r) => r.items));
  return (
    <div className="page-form space-y-8">
      {head}
      <section id="requests" className="scroll-mt-20 space-y-3">
        <h2 className="h2">Запросы клиентов</h2>
        <p className="text-sm text-muted">Клиент вправе попросить выгрузку или стирание своих данных; ответить нужно в течение месяца. Публичной страницы нет: запрос приходит письмом или сообщением, вы записываете его здесь. За {normalizeRetention(cfg).reminderDays} дней до срока появится задача-напоминание.</p>
        <RequestForm contacts={contacts} />
        {requests.length === 0 ? <p className="text-sm text-muted">Запросов пока нет.</p> : (
          <ul className="space-y-2">{requests.map((r) => (
            <li key={r.id} className="card space-y-2 p-4 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><b>{r.label}</b><span>{REQUEST_KIND_LABEL[r.kind]}</span>
                {r.contactId ? <Link href={`/crm/contacts/${r.contactId}/data`} className="font-semibold text-primary">{r.contactName || "клиент"}</Link> : <span className="text-muted">клиент не выбран</span>}
                <span className="ml-auto rounded-full bg-stone-2 px-2 py-0.5 text-xs">{STATUS[r.status]}</span></div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted"><span>получен {dm(r.receivedAt)}</span><span>срок {dm(r.dueAt)}</span>
                {r.status !== "done" && r.status !== "rejected" && <span className={r.overdue ? "font-semibold text-bad-text" : r.daysLeft <= 5 ? "font-semibold text-warn-text" : ""}>{r.overdue ? "срок вышел" : `осталось дней: ${r.daysLeft}`}</span>}
                {r.closedAt && <span>закрыт {dm(r.closedAt)}</span>}</div>
              <RequestStatus id={r.id} status={r.status} kind={r.kind} identityChecked={r.identityChecked} />
            </li>))}</ul>)}
      </section>

      <section id="retention" className="scroll-mt-20 space-y-3">
        <h2 className="h2">Сроки хранения</h2>
        <p className="text-sm text-muted">Сроки ниже — предложения по умолчанию, измените под ваши правила. Каждую ночь система только составляет отчёт «что было бы удалено» и кладёт его в «Решения». Удаляется лишь то, что вы утвердите, и только если оно всё ещё старше срока.{flags["data.retention"] === false && " Сейчас ночная проверка выключена в настройках функций."}</p>
        <RetentionSettings cfg={normalizeRetention(cfg)} />
        {reports.length > 0 && (
          <div className="space-y-2"><h3 className="text-sm font-semibold">Последние отчёты</h3>
            <ul className="space-y-2">{reports.map((r) => (
              <li key={r.id} className="card space-y-1 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-x-3"><b>Отчёт №{r.number}</b><span className="text-muted">{dm(r.createdAt)}</span><span className="ml-auto rounded-full bg-stone-2 px-2 py-0.5 text-xs">{RSTATUS[r.status]}</span>
                  {r.status === "pending" && <Link href="/decisions" className="font-semibold text-primary">Решить</Link>}</div>
                <ul className="text-muted">{r.items.slice(0, 5).map((i, n) => <li key={n}>{RULE[i.rule]}: {names.get(i.contactId)?.name || "клиент"} (с {dm(new Date(i.since))})</li>)}{r.items.length > 5 && <li>и ещё {r.items.length - 5}</li>}</ul>
              </li>))}</ul></div>)}
      </section>
    </div>
  );
}
