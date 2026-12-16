import Link from "next/link";
import clsx from "clsx";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { markRead, isManualConversation } from "@/lib/crm/service";
import { channelReady } from "@/lib/crm/channels";
import { isUuid } from "@/lib/http";
import { toCents, fmtMoney } from "@/lib/money";
import { CHANNEL_LABEL, stageLabel, ORDER_STAGE_LABEL } from "@/lib/crm/constants";
import { ago, dm, hm, minutesLeft } from "@/lib/time";
import { Avatar, ChannelIcon, Icon, BizChip, Pill, Money } from "@/components/ui";
import { Thread, ConvActions, ContextActions } from "./thread";
import { ClientSheet } from "./client-sheet";
import { UnsubscribedBanner } from "@/components/consent/unsubscribed-banner";
import { ContactLink, telHref } from "@/components/ui/contact-link";
import { latestTriage } from "@/lib/messaging/triage";
import { latestSummary } from "@/lib/messaging/summary";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { FilterChips } from "@/components/ui/filter-chips";
import { INBOX_VIEWS_V2, inboxChipCounts, isViewV2, newLeadsRange, newPeopleIds } from "@/lib/messaging/inbox-views";
import { t as tl } from "@/i18n";
import { mediaViews } from "@/lib/channels/media";

const VIEWS = [
  { key: "open", get label() { return tl("clients.view.otkrytye"); } },
  { key: "unread", get label() { return tl("clients.view.zhdutOtveta"); } },
  { key: "mine", get label() { return tl("clients.view.moi"); } },
  { key: "closed", get label() { return tl("common.common.zakrytye"); } },
];

const PAGE = 100;

export async function InboxView({ selectedId, sp, brief }: { selectedId?: string; sp: { view?: string; ch?: string; n?: string }; /** Правая колонка «Бриф клиента» (1D.7); без неё — прежняя панель. */ brief?: React.ReactNode }) {
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  const biz = scopeBiz(scope);
  // `ui.owner_v2`: чипы «Новые заявки · Ждут ответа · Все» (числа из `lib/numbers`); без флага — прежние вкладки.
  const v2 = (await loadFeatureFlags())["ui.owner_v2"] === true;
  const chips = v2 ? await inboxChipCounts(biz) : null;
  const view = v2
    ? (isViewV2(sp.view) ? sp.view : chips!.new > 0 ? "new" : chips!.unread > 0 ? "unread" : "all")
    : sp.view ?? "open";
  const cv = schema.conversations;
  const conds = [inArray(cv.business, biz)];
  if (v2) { if (view !== "all") conds.push(ne(cv.status, "closed")); }
  else if (view === "closed") conds.push(eq(cv.status, "closed")); else conds.push(ne(cv.status, "closed"));
  if (v2 && view === "new") conds.push(sql`${cv.contactId} in ${newPeopleIds(biz, newLeadsRange())}`);
  // «Ждут ответа» = the client wrote and nobody has answered (SLA timer running); opening a dialog only clears the unread counter.
  if (view === "unread") conds.push(isNotNull(cv.slaDueAt));
  if (view === "mine" && session) conds.push(eq(cv.assigneeId, session.userId));
  const CH = ["instagram", "whatsapp", "messenger", "telegram", "email", "phone"] as const;
  const limit = Math.min(1000, Math.max(PAGE, Number(sp.n) || PAGE));
  if (sp.ch && (CH as readonly string[]).includes(sp.ch)) conds.push(eq(cv.channel, sp.ch as (typeof CH)[number]));
  const list = await db().select({ c: cv, name: schema.contacts.name }).from(cv)
    .innerJoin(schema.contacts, eq(schema.contacts.id, cv.contactId))
    .where(and(...conds)).orderBy(desc(sql`${cv.slaDueAt} is not null`), desc(sql`${cv.unread} > 0`), desc(cv.lastMessageAt)).limit(limit + 1);
  const hasMore = list.length > limit;
  if (hasMore) list.pop();

  let thread: React.ReactNode = (
    <div className="hidden flex-1 items-center justify-center text-center text-sm text-muted md:flex">
      <div><Icon name="chat" className="mx-auto mb-3 h-8 w-8 text-ink/20" />{tl("clients.view.vyberiteDialogSleva")}<br />{tl("clients.view.novyeSoobscheniyaIzInstagram")}<br />{tl("clients.view.klientNapisalIliPozvonil")}<Link href="/inbox/new" className="font-semibold text-primary hover:underline">{tl("clients.view.zapishiteObraschenieVruchnuyu")}</Link>.</div>
    </div>
  );
  if (selectedId && isUuid(selectedId)) {
    const [conv] = await db().select().from(cv).where(eq(cv.id, selectedId));
    if (conv) {
      if (conv.unread) await markRead(conv.id);
      const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
      const [msgsDesc, deals, orders, bookings, templates, users] = await Promise.all([
        // the latest 300 messages (not the oldest), shown oldest-first
        db().select().from(schema.messages).where(eq(schema.messages.conversationId, conv.id)).orderBy(desc(schema.messages.createdAt)).limit(300),
        db().select().from(schema.deals).where(and(eq(schema.deals.contactId, contact.id), eq(schema.deals.status, "open"))),
        db().select().from(schema.orders).where(and(eq(schema.orders.contactId, contact.id), sql`${schema.orders.stage} not in ('done','cancelled')`)),
        db().select().from(schema.bookings).where(and(eq(schema.bookings.contactId, contact.id), sql`${schema.bookings.startsAt} > now()`)).orderBy(sql`${schema.bookings.startsAt} asc`).limit(3),
        db().select().from(schema.replyTemplates).where(eq(schema.replyTemplates.business, conv.business)),
        db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users),
      ]);
      const [triage, summary] = await Promise.all([latestTriage(conv.id).catch(() => null), latestSummary(conv.id).catch(() => null)]);
      const msgs = msgsDesc.reverse();
      // 0056: photos, voice notes (with the transcript) and files of the messages
      const media = await mediaViews(msgs).catch(() => ({} as Awaited<ReturnType<typeof mediaViews>>));
      const names = Object.fromEntries(users.map((u) => [u.id, u.name]));
      const manualDialog = isManualConversation(conv);
      const canSendChannel = await channelReady(conv.business, conv.channel);
      const openOrder = orders.find((o) => toCents(o.total) - toCents(o.paid) > 0);
      const nextDate = bookings[0]?.startsAt ?? orders.map((o) => o.measureAt ?? o.deliveryAt ?? o.pickupAt).find((d) => d && d > new Date()) ?? null;
      const vars = {
        имя: contact.name.split(" ")[0] || undefined, адрес: contact.address ?? orders.find((o) => o.address)?.address ?? undefined,
        дата: nextDate ? `${dm(nextDate)}, ${hm(nextDate)}` : undefined, сумма: openOrder ? fmtMoney(toCents(openOrder.total) - toCents(openOrder.paid)) : undefined,
        номер: openOrder ? String(openOrder.number) : undefined,
      };
      const windowLeft = minutesLeft(conv.windowEndsAt);
      const windowed = conv.channel === "whatsapp" || conv.channel === "instagram";
      const panel = (
        <>
            <div className="border-b border-line p-4">
              <div className="flex items-center gap-3">
                <Avatar name={contact.name} size={44} />
                <div className="min-w-0">
                  <Link href={`/crm/contacts/${contact.id}`} className="block font-semibold hover:text-primary max-sm:whitespace-normal sm:truncate">{contact.name}</Link>
                  <div className="text-xs text-muted">{tl("clients.view.klientS", { createdAt: dm(contact.createdAt) })}</div>
                </div>
              </div>
              <dl className="mt-4 space-y-1.5 text-sm">
                {contact.phone && <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">{tl("common.common.telefon")}</dt><dd><ContactLink kind="tel" value={contact.phone} /></dd></div>}
                {contact.email && <div className="flex gap-2"><dt className="w-20 text-muted">{tl("common.common.pochta")}</dt><dd className="truncate">{contact.email}</dd></div>}
                {contact.igUsername && <div className="flex gap-2"><dt className="w-20 text-muted">Instagram</dt><dd>@{contact.igUsername}</dd></div>}
                <div className="flex gap-2"><dt className="w-20 text-muted">{tl("clients.common.yazyk")}</dt><dd>{contact.language.toUpperCase()}</dd></div>
              </dl>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {contact.businesses.map((b) => <BizChip key={b} biz={b} />)}
                {contact.tags.map((t) => <Pill key={t}>{t}</Pill>)}
              </div>
            </div>
            <div className="space-y-5 p-4">
              <ContextActions contactId={contact.id} business={conv.business} businesses={contact.businesses} contactName={contact.name} />
              {deals.length > 0 && (
                <div>
                  <div className="mb-2 text-xs font-medium text-muted">{tl("clients.common.otkrytyeSdelki")}</div>
                  <ul className="space-y-1.5">{deals.map((d) => (
                    <li key={d.id}><Link href={`/crm/deals/${d.id}`} className={clsx("block rounded-lg border border-line p-2.5 text-sm hover:border-ink/20 rail", BIZ[d.business].rail)}>
                      <div className="font-medium">{d.title}</div>
                      <div className="text-xs text-muted">{stageLabel(d.stage, d.business)}{Number(d.value) > 0 && <> · <Money value={d.value} /></>}</div>
                    </Link></li>))}</ul>
                </div>
              )}
              {orders.length > 0 && (
                <div>
                  <div className="mb-2 text-xs font-medium text-muted">{tl("common.common.zakazyHomestory")}</div>
                  <ul className="space-y-1.5">{orders.map((o) => (
                    <li key={o.id}><Link href={`/orders/${o.id}`} className="block rounded-lg border border-line p-2.5 text-sm hover:border-ink/20 rail rail-homestory">
                      <div className="font-medium">№{o.number}</div><div className="text-xs text-muted">{ORDER_STAGE_LABEL[o.stage]}</div>
                    </Link></li>))}</ul>
                </div>
              )}
              {bookings.length > 0 && (
                <div>
                  <div className="mb-2 text-xs font-medium text-muted">{tl("clients.common.zapisiVPolar")}</div>
                  <ul className="space-y-1 text-sm">{bookings.map((b) => <li key={b.id} className="rail rail-polar py-1"><span className="num font-medium">{dm(b.startsAt)}, {hm(b.startsAt)}</span> <span className="text-muted">{b.serviceTitle}</span></li>)}</ul>
                </div>
              )}
              {contact.note && <div><div className="mb-1 text-xs font-medium text-muted">{tl("common.common.zametka")}</div><p className="whitespace-pre-line text-sm">{contact.note}</p></div>}
            </div>
                  </>
      );
      thread = (
        <>
          <section className="flex min-w-0 flex-1 flex-col border-line md:border-r">
            <div className="flex items-center gap-3 border-b border-line bg-white px-4 py-3">
              <Link href="/inbox" className="btn-quiet -ml-2 md:hidden" aria-label={tl("clients.view.nazadKSpisku")}><Icon name="back" /></Link>
              <span className="hidden sm:inline-flex"><Avatar name={contact.name} size={36} biz={conv.business} /></span>
              <div className="min-w-0 flex-1">
                <Link href={`/crm/contacts/${contact.id}`} className="block truncate font-semibold hover:text-primary">{contact.name}</Link>
                <div className="flex items-center gap-1.5 text-xs text-muted">
                  <ChannelIcon channel={conv.channel} className="h-3.5 w-3.5" />{CHANNEL_LABEL[conv.channel]}<span aria-hidden>·</span>{BIZ[conv.business].short}
                  {windowed && windowLeft !== null && (windowLeft > 0
                    ? <span className={clsx("ml-1 hidden sm:inline", windowLeft < 120 && "text-warn-text")}>{tl("clients.view.oknoOtvetaEsche")}{windowLeft >= 60 ? tl("clients.view.ch", { windowLeft: Math.floor(windowLeft / 60) }) : tl("clients.view.min", { windowLeft })}</span>
                    : <span className="ml-1 hidden text-bad-text sm:inline">{tl("clients.view.oknoChZakryto")}</span>)}
                </div>
              </div>
              {telHref(contact.phone) && <a href={telHref(contact.phone)!} className="btn-quiet min-h-[44px] min-w-[44px] justify-center" aria-label={tl("common.common.pozvonit", { phone: contact.phone })}><Icon name="phone" className="h-5 w-5" /></a>}
              <ClientSheet name={contact.name}>{brief ?? panel}</ClientSheet>
              <ConvActions id={conv.id} status={conv.status} assignedToMe={conv.assigneeId === session?.userId} />
            </div>
            {contact.unsubscribedAt && <UnsubscribedBanner contactId={contact.id} />}
            <Thread
              conversationId={conv.id}
              messages={msgs.map((m) => ({ id: m.id, direction: m.direction, text: m.text, at: m.createdAt.toISOString(), delivery: m.delivery, error: m.error, author: m.authorId ? names[m.authorId] ?? "" : "", media: media[m.id], fromPhone: m.fromPhone }))}
              templates={templates.map((t) => ({ id: t.id, title: t.title, text: t.text }))}
              contactName={contact.name}
              contactPhone={contact.phone}
              vars={vars}
              canSend={!manualDialog && canSendChannel}
              channel={conv.channel}
              manualDialog={manualDialog}
              channelLabel={CHANNEL_LABEL[conv.channel]}
              windowClosed={windowed && windowLeft !== null && windowLeft <= 0}
              triage={triage}
              summary={summary}
            />
          </section>
          <aside className="hidden w-[300px] shrink-0 overflow-y-auto bg-white xl:block">{brief ?? panel}</aside>
        </>
      );
    }
  }

  const qs = (v: string) => `?view=${v}${sp.ch ? `&ch=${sp.ch}` : ""}`;
  return (
    <div className="-mx-4 -mb-24 -mt-6 flex h-[calc(100dvh-153px)] md:-mx-8 md:h-[calc(100dvh-112px)] lg:-mb-10 lg:h-[calc(100dvh-56px)]">
      <section className={clsx("w-full shrink-0 flex-col border-r border-line bg-white/50 md:flex md:w-[340px]", selectedId ? "hidden" : "flex")}>
        <div className="border-b border-line px-3 pb-2 pt-3">
          <div className="mb-2 flex items-center justify-between px-1"><h1 className="text-lg font-semibold">{tl("clients.common.inboks")}</h1>
            <div className="flex items-center gap-0.5">
              <Link href="/inbox/new" className="btn-primary mr-1 min-h-[44px] min-w-[44px] px-2.5 py-1 text-small" aria-label={tl("clients.common.zapisatZvonokIliSoobschenie")} title={tl("clients.common.zapisatZvonokIliSoobschenie")}><Icon name="plus" className="h-4 w-4" /><span className="hidden lg:inline xl:hidden 2xl:inline">{tl("clients.view.zvonok")}</span></Link>
              <details className="relative">
                <summary className={clsx("flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 rounded-md px-2.5 text-small font-semibold", sp.ch ? "bg-ink text-white" : "text-muted hover:bg-stone-2")}>{sp.ch ? CHANNEL_LABEL[sp.ch] ?? tl("clients.common.kanal") : tl("clients.common.kanal")} ▾</summary>
                <div className="absolute right-0 z-20 mt-1 w-48 rounded-xl border border-line bg-white py-1 shadow-pop">
                  {["instagram", "whatsapp", "messenger", "telegram", "email", "phone"].map((ch) => (
                    <Link key={ch} href={sp.ch === ch ? `?view=${view}` : `?view=${view}&ch=${ch}`} aria-current={sp.ch === ch ? "true" : undefined}
                      className={clsx("flex min-h-[44px] items-center gap-2.5 px-3 text-sm hover:bg-stone", sp.ch === ch && "font-semibold")}><ChannelIcon channel={ch} />{CHANNEL_LABEL[ch]}{sp.ch === ch && <span className="ml-auto text-xs text-muted">{tl("clients.view.sbrosit")}</span>}</Link>
                  ))}
                </div>
              </details>
            </div>
          </div>
          {chips ? (
            <FilterChips label={tl("clients.view.kakieDialogiPokazat")} value={view} hrefFor={(v) => qs(v)}
              options={INBOX_VIEWS_V2.map((o) => ({ value: o.key, label: o.label, count: chips[o.key === "new" ? "new" : o.key === "unread" ? "unread" : "all"] }))} />
          ) : (
          <nav className="flex gap-1 overflow-x-auto">
            {VIEWS.map((v) => <Link key={v.key} href={qs(v.key)} className={clsx("shrink-0 rounded-full px-3 py-1.5 text-small font-semibold", view === v.key ? "bg-ink text-white" : "text-muted hover:bg-stone-2")}>{v.label}</Link>)}
          </nav>
          )}
        </div>
        <ul className="flex-1 overflow-y-auto">
          {list.length === 0 && <li className="px-6 py-10 text-center text-sm text-muted">{view === "unread" ? tl("clients.view.vseDialogiOtvecheny") : view === "new" ? tl("clients.view.novyhZayavokSNachala") : tl("clients.view.zdesPusto")} {view !== "open" && view !== "all" && <Link href={v2 ? "?view=all" : "?view=open"} className="font-semibold text-primary">{v2 ? tl("clients.view.pokazatVse") : tl("clients.view.pokazatOtkrytye")}</Link>}<div className="mt-3"><Link href="/inbox/new" className="font-semibold text-primary hover:underline">{tl("clients.view.zapisatObraschenieVruchnuyu")}</Link></div></li>}
          {list.map(({ c, name }) => {
            const late = c.slaDueAt && c.slaDueAt < new Date() && c.status !== "closed";
            return (
              <li key={c.id}>
                <Link href={`/inbox/${c.id}${qs(view)}`} aria-current={c.id === selectedId ? "page" : undefined}
                  className={clsx("flex gap-3 border-b border-line/70 px-3.5 py-3 rail", BIZ[c.business].rail, c.id === selectedId ? "bg-primary/[0.06]" : "hover:bg-white")}>
                  <Avatar name={name} size={38} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className={clsx("truncate text-sm", c.unread ? "font-bold" : "font-medium")}>{name}</span>
                      <ChannelIcon channel={c.channel} className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className={clsx("num ml-auto shrink-0 text-xs", late ? "font-semibold text-bad-text" : "text-muted")}>{ago(c.lastMessageAt)}</span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={clsx("flex-1 truncate text-small", c.unread ? "text-ink" : "text-muted")}>{c.lastPreview}</span>
                      {c.unread > 0 ? <span className="num rounded-full bg-primary px-1.5 text-micro font-semibold text-white">{c.unread}</span>
                        : c.slaDueAt && c.status !== "closed" ? <span className={clsx("shrink-0 rounded px-1.5 text-micro font-semibold", late ? "bg-bad/10 text-bad-text" : "bg-warn/10 text-warn-text")}>{tl("clients.common.zhdetOtveta")}</span> : null}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
          {view === "new" && chips && chips.newNoDialog > 0 && (
            <li className="border-b border-line/70 px-3.5 py-3 text-small text-muted" data-new-no-dialog>
              {tl("clients.dealSync.newNoDialog", { n: chips.newNoDialog })} <Link href="/crm/contacts" className="font-semibold text-primary hover:underline">{tl("clients.dealSync.openClients")}</Link>
            </li>
          )}
          {hasMore && <li className="p-3 text-center"><Link href={`${qs(view)}&n=${limit + PAGE}`} className="btn-ghost w-full">{tl("clients.view.pokazatEsche")}</Link></li>}
        </ul>
      </section>
      <div className={clsx("min-w-0 flex-1", selectedId ? "flex" : "hidden md:flex")}>{thread}</div>
    </div>
  );
}
