import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { seesMoney } from "@/lib/auth/can";
import { fmt } from "@/lib/format";
import { Icon } from "@/components/ui";
import { CommandBar } from "@/components/command-bar";
import { NotConnected } from "@/components/ui/not-connected";
import { aiReady } from "@/lib/ai";
import { ownerToday } from "@/lib/today/owner";
import { digest } from "@/lib/digest";
import { adminDay } from "@/lib/today/admin";
import { myDay } from "@/lib/today/staff";
import { closeDayPlan } from "@/lib/today/close-day";
import { approvalViews, pendingApprovalsFor } from "@/lib/approvals";
import { OwnerView } from "@/components/today/owner-view";
import { AdminView } from "@/components/today/admin-view";
import { MyDayView } from "@/components/today/my-day";
import { CloseDayScreen, type PlanDTO } from "@/components/today/close-day";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

function greeting(d: Date) {
  const h = Number(fmt(d, "H"));
  return h < 5 ? "Доброй ночи" : h < 12 ? "Доброе утро" : h < 18 ? "Добрый день" : "Добрый вечер";
}

/** «Сегодня» по должности (SPEC §3.1): владелец и менеджер — решения и «горит»; администратор Polar — день; мастер, менеджер HS, SMM — «Мой день». `?close=day` — «Закрыть день». */
export default async function Today({ searchParams }: { searchParams: Promise<{ close?: string; biz?: string }> }) {
  const [session, scope, sp] = await Promise.all([getSession(), getScope(), searchParams]);
  if (!session) redirect("/login");
  const now = new Date();
  const biz = scopeBiz(scope).filter((b) => session.businesses.includes(b));
  const first = session.name?.split(" ")[0] || "Глеб";
  const staff = session.role === "staff";
  const admin = session.role !== "owner" && session.job === "admin" && session.businesses.includes("polar");

  if (sp.close === "day") {
    const pick: Business = sp.biz === "polar" || sp.biz === "homestory" ? sp.biz : admin || (biz.length === 1 && biz[0] === "polar") ? "polar" : "homestory";
    if (!session.businesses.includes(pick) || (pick === "polar" && !(session.role !== "staff" || session.job === "admin"))) redirect("/");
    const plan = await closeDayPlan(session, pick, now);
    const dto = JSON.parse(JSON.stringify(plan)) as PlanDTO;
    return <CloseDayScreen plan={dto} />;
  }

  const header = (
    <header>
      <div className="sub first-letter:uppercase">{fmt(now, "EEEE, d MMMM")}</div>
      <h1 className="h1 mt-1">{greeting(now)}, {first}</h1>
      {!staff && !admin && (
        <nav aria-label="Быстрые действия" className="mt-4 grid grid-cols-3 gap-2 sm:hidden">
          <Link href="/inbox/new" className="btn-primary min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="chat" className="h-5 w-5" />Звонок</Link>
          {biz.includes("polar") ? <Link href="/bookings/new" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="drop" className="h-5 w-5" />Запись</Link>
            : <Link href="/orders/new" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="order" className="h-5 w-5" />Заказ</Link>}
          <Link href="/finance?pay=1" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-[13px]"><Icon name="euro" className="h-5 w-5" />Оплата</Link>
        </nav>
      )}
    </header>
  );

  if (admin) {
    const [day, today] = await Promise.all([adminDay(now), ownerToday(["polar"], now)]);
    return <div className="page-wide space-y-6">{header}<AdminView day={day} endingPasses={today.facts["passes.ending"]} firstName={first} /></div>;
  }

  if (staff) {
    const d = await myDay(session, now);
    const closeBiz = session.businesses.includes("homestory") ? "homestory" : "polar";
    return <div className="page-wide max-w-xl space-y-4">{header}<MyDayView day={d} closeHref={session.job === "smm" ? null : `/?close=day&biz=${closeBiz}`} /></div>;
  }

  const today = await ownerToday(biz, now, session);
  const [dg, pending] = await Promise.all([digest("daily", { biz, now, session, today }), pendingApprovalsFor(session)]);
  const views = await approvalViews(session, pending);
  const green = { green: views.filter((v) => v.green).length, total: today.facts.decisions ?? 0, groups: today.decisionGroups.map((g) => ({ label: g.label, n: g.n })) };
  const jarvisReady = await aiReady();
  return (
    <div className="page-wide space-y-6">
      {header}
      <OwnerView biz={biz} today={today} dg={dg} green={green} money={seesMoney(session) && (session.role === "owner" || session.flags.finance)} canEditGoals={session.role === "owner"} />
      <section aria-label="Jarvis">
        {jarvisReady ? <CommandBar /> : <NotConnected what="Ассистент (AI)" manualAction="все данные доступны в разделах слева, а найти клиента, заказ или задачу можно поиском (⌘K или кнопка «Поиск»)." href="/settings#integrations" hrefLabel="Подключить помощника" />}
      </section>
    </div>
  );
}
