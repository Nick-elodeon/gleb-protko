/** Серверные обёртки «Ссылка клиенту» для карточки КП и карточки заказа (4A): готовят данные для клиентского `ClientLinks`. */
import { getSetting } from "@/lib/settings";
import { appUrlIsLocal, quoteAwaitsApproval } from "@/lib/quote";
import { cardLinks } from "@/lib/orders-public/links";
import type { Order, Quote } from "@/lib/db/schema";
import { ClientLinks, type ClientLinkItem } from "./client-links";

const first = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] ?? "";

async function quoteItem(q: Quote, name: string | null): Promise<ClientLinkItem> {
  const texts = await getSetting("homestory.quoteTexts");
  const greeting = (texts[q.language]?.greeting ?? texts.ru.greeting).replace(/\{имя\}/g, first(name));
  const awaits = q.status === "draft" ? false : await quoteAwaitsApproval(q.id);
  return {
    purpose: "quote", refId: q.id, title: `КП №${q.number}`, hint: "Клиент видит позиции, сумму, срок; может принять КП или задать вопрос.",
    links: (await cardLinks({ type: "quote", id: q.id })).filter((l) => l.purpose === "quote"),
    disabled: q.status === "draft" ? "КП ещё не отправлено. Ссылка появится после «Отправить клиенту»." : awaits ? "КП ждёт утверждения: ссылку можно выдать после решения." : null,
    message: `${greeting}\n{url}`,
  };
}

/** Блок в карточке КП. */
export async function QuoteLinksBlock({ quote, name, phone, canEdit }: { quote: Quote; name: string | null; phone: string | null; canEdit: boolean }) {
  return <ClientLinks items={[await quoteItem(quote, name)]} phone={phone} canEdit={canEdit} urlIsLocal={appUrlIsLocal()} />;
}

/** Блок в карточке заказа: статус заказа, выбор окон для замера (пошив), КП (если оно есть и клиент-деньги видны). */
export async function OrderLinksBlock({ order, name, phone, quote, canEdit, money }: { order: Order; name: string | null; phone: string | null; quote: Quote | null; canEdit: boolean; money: boolean }) {
  const own = await cardLinks({ type: "order", id: order.id });
  const hi = first(name);
  const items: ClientLinkItem[] = [
    { purpose: "order", refId: order.id, title: "Статус заказа", hint: "Этапы, даты и фото, помеченные «показать клиенту». Можно задать вопрос.", links: own.filter((l) => l.purpose === "order"),
      disabled: order.stage === "cancelled" ? "Заказ отменён." : null, message: `Здравствуйте${hi ? `, ${hi}` : ""}! Статус вашего заказа №${order.number}:\n{url}` },
  ];
  if (order.kind === "sewing") items.push({
    purpose: "measure", refId: order.id, title: "Выбор времени замера", hint: "Клиент отмечает удобные окна и оставляет адрес: вам приходит задача «Согласовать замер».", links: own.filter((l) => l.purpose === "measure"),
    disabled: order.stage === "cancelled" ? "Заказ отменён." : null, message: `Здравствуйте${hi ? `, ${hi}` : ""}! Выберите, пожалуйста, удобное время для замера:\n{url}`,
  });
  if (money && quote) items.push(await quoteItem(quote, name));
  return <ClientLinks items={items} phone={phone} canEdit={canEdit} urlIsLocal={appUrlIsLocal()} />;
}
