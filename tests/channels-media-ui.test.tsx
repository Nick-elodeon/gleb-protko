/** Каналы и медиа (16.12): пузыри с фото / голосовым и расшифровкой / PDF, «с телефона», шаблон при закрытом окне, кнопка «Файл»,
 *  карточки «Каналов» (Тест, «Пока в Битриксе», вход через Meta), права Meta для «Входящих». */
import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/inbox/1", useSearchParams: () => new URLSearchParams() }));

import { MessageMedia, type MediaView } from "@/components/inbox/media";
import { Thread } from "@/components/inbox/thread";
import { ChannelsPanel, type CardView } from "@/components/settings/channels-panel";
import { ToastProvider } from "@/components/ui/toast";

const m = (p: Partial<MediaView>): MediaView => ({ url: "/api/attachments/a1", mime: "image/jpeg", name: null, kind: "image", bytes: 1000, durationSec: null, transcript: null, failed: null, pending: false, ...p });
const wrap = (el: React.ReactElement) => renderToStaticMarkup(createElement(ToastProvider, null, el));

describe("медиа в переписке", () => {
  it("фото (2 → сетка «1 / 2»), голосовое с расшифровкой, PDF-чип с размером, файл, который не пришёл", () => {
    const html = renderToStaticMarkup(createElement(MessageMedia, { out: false, media: [
      m({}), m({ url: "/api/attachments/a2" }),
      m({ kind: "voice", mime: "audio/ogg", url: "/api/attachments/v1", durationSec: 42, transcript: "Тюль светлый, до пола" }),
      m({ kind: "document", mime: "application/pdf", url: "/api/attachments/p1", name: "Ткани HomeStory — римские 2026.pdf", bytes: 3_355_443 }),
      m({ kind: "document", url: null, name: "Смета.pdf", failed: "не удалось скачать" }),
    ] }));
    expect(html).toContain("1 / 2");
    expect(html).toContain('src="/api/attachments/v1"');
    expect(html).toContain("Расшифровка");
    expect(html).toContain("«Тюль светлый, до пола»");
    expect(html).toContain("0:42");
    expect(html).toContain("Ткани HomeStory — римские 2026.pdf");
    expect(html).toContain("3,2 МБ");
    expect(html).toContain('href="/api/attachments/p1?download=1"');
    expect(html).toContain("Смета.pdf: файл не пришёл (не удалось скачать)");
  });

  it("пузырь «с телефона», кнопка «Файл» в композере, при закрытом окне WhatsApp — «Отправить шаблон» вместо файлов", () => {
    const base = { conversationId: "c1", templates: [], contactName: "Илзе Берзиня", contactPhone: "+37120000001", vars: {}, channel: "whatsapp", channelLabel: "WhatsApp", manualDialog: false };
    const msgs = [{ id: "1", direction: "out" as const, text: "Илзе, фото получили!", at: "2026-12-16T08:11:00Z", delivery: "read", error: null, author: "Анна Б.", fromPhone: true }];
    const open = wrap(createElement(Thread, { ...base, messages: msgs, canSend: true, windowClosed: false }));
    expect(open).toContain("с телефона");
    expect(open).toContain("Прикрепить фото или файл");
    expect(open).not.toContain("Отправить шаблон");
    const closed = wrap(createElement(Thread, { ...base, messages: msgs, canSend: true, windowClosed: true }));
    expect(closed).toContain("Окно 24 ч закрыто");
    expect(closed).toContain("Отправить шаблон");
    expect(closed).not.toContain("Прикрепить фото или файл");
  });
});

describe("«Настройки → Каналы»", () => {
  const card = (p: Partial<CardView>): CardView => ({ key: "k", channel: "whatsapp", businesses: ["homestory"], accountId: "a1", display: "+371 2000 0012", status: "connected", inBitrix: false, defaultService: "order", services: ["order", "cleaning"], lastAt: null, lastLabel: "сегодня 10:34", note: null, error: null, provider: "meta", connect: "whatsapp", canTest: true, ...p });
  it("карточки по артборду: телефон + панель, Тест, «Пока в Битриксе», Войти через Meta, Gmail → почта", () => {
    const html = wrap(createElement(ChannelsPanel, { metaReady: null, hooks: { meta: "https://x/api/webhooks/meta", wa360: "https://x/api/webhooks/wa360" }, candidates: [], cards: [
      card({}),
      card({ key: "w2", businesses: ["polar"], accountId: null, display: "", status: "bitrix", inBitrix: true, lastLabel: null, canTest: false, services: [] }),
      card({ key: "ig", channel: "instagram", accountId: null, display: "", status: "off", connect: "meta", canTest: false, lastLabel: null, services: [] }),
      card({ key: "gm", channel: "email", businesses: ["polar"], accountId: null, display: "", status: "off", connect: "mail", canTest: false, lastLabel: null, services: [] }),
    ] }));
    expect(html).toContain("WhatsApp HomeStory");
    expect(html).toContain("Телефон + панель.");
    expect(html).toContain("Последнее: сегодня 10:34");
    expect(html).toContain(">Тест<");
    expect(html).toContain("Пока в Битриксе");
    expect(html).toContain("Виртуальном WhatsApp");
    expect(html).toContain('href="/api/integrations/meta/start?kind=meta_inbox&amp;business=homestory"');
    expect(html).toContain('href="/settings/mail"');
    expect(html).toContain("Подключено 1");
    expect(html).toContain("Нужно внимание 1");
    expect(html).toContain("Не подключено 2");
  });

  it("вход через Meta для «Входящих» просит права на сообщения", async () => {
    process.env.META_APP_ID = "app1"; process.env.META_APP_SECRET = "sec";
    const { authUrl, oauthStatus } = await import("@/lib/content/publish/oauth");
    const u = new URL(authUrl("meta_inbox", "st"));
    expect(u.searchParams.get("scope")).toContain("pages_messaging");
    expect(u.searchParams.get("scope")).toContain("instagram_manage_messages");
    expect(new URL(authUrl("meta", "st")).searchParams.get("scope")).not.toContain("pages_messaging");
    expect(oauthStatus().meta_inbox.configured).toBe(true);
  });
});
