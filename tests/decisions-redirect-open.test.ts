/**
 * П3 волна 2, фаза B (03-spec §3.4): `/decisions` → `/` с сохранением query, `/?open=<id>` открывает карточку,
 * старые ссылки из Telegram (`/decisions?open=<uuid>`) работают бессрочно.
 */
import { describe, it, expect } from "vitest";
import { decisionsRedirect } from "@/lib/decisions/redirect";
import { partitionReady } from "@/lib/decisions/feed";
import type { ApprovalView } from "@/lib/approvals/views";
import { readFileSync } from "node:fs";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("decisionsRedirect", () => {
  it("старая ссылка из Telegram: open сохраняется", () => {
    expect(decisionsRedirect({ open: ID }, 0)).toBe(`/?open=${ID}`);
  });
  it("open важнее вкладки и всего остального; прочие параметры сохраняются, tab и kind для главной не нужны", () => {
    expect(decisionsRedirect({ open: ID, tab: "resolved", kind: "outbox", task: "t1", biz: "polar" }, 5)).toBe(`/?open=${ID}&task=t1&biz=polar`);
    expect(decisionsRedirect({ open: ID, f: ["money", "ads"] }, 0)).toBe(`/?open=${ID}&f=money&f=ads`);
  });
  it("мусор вместо номера не уходит на главную с чужим параметром", () => {
    expect(decisionsRedirect({ open: "../../etc" }, 0)).toBeNull();
    expect(decisionsRedirect({ open: "javascript:1" }, 0)).toBeNull();
  });
  it("просто /decisions и «Ждут меня» → главная, но только если здесь не осталось того, чего нет в ленте на главной", () => {
    expect(decisionsRedirect({}, 0)).toBe("/");
    expect(decisionsRedirect({ tab: "mine" }, 0)).toBe("/");
    expect(decisionsRedirect({}, 2)).toBeNull(); // 2 задачи «Отправить вручную» не прячем
  });
  it("вкладки без нового адреса и фильтр по виду остаются на /decisions", () => {
    for (const q of [{ tab: "resolved" }, { tab: "mentions" }, { tab: "all" }, { tab: "expired" }, { kind: "outbox" }, { tab: "mine", kind: "post.publish" }]) expect(decisionsRedirect(q, 0)).toBeNull();
  });
});

describe("новые ссылки на карточку — в новом формате", () => {
  it("«не готово» ведёт на /?open=, а не на /decisions", () => {
    const v = { id: ID, title: "Пост", entity: null, stale: true, checks: [], shadow: false } as unknown as ApprovalView;
    expect(partitionReady([v]).blocked[0].href).toBe(`/?open=${ID}`);
  });
  it("лента и страница читают ?open= и не знают ни слова про коды 2FA", () => {
    const page = readFileSync("src/app/(app)/page.tsx", "utf8");
    expect(page).toContain("sp.open");
    expect(page).toContain("ApprovalsBoard");
    expect(page).toMatch(/redirect\(`\/decisions\?open=\$\{sp\.open\}`\)/); // без ui.owner_v2 карточка живёт на старом месте
    for (const f of ["src/components/today/today-feed.tsx", "src/components/today/owner-today.tsx", "src/components/today/feed-card.tsx"]) expect(readFileSync(f, "utf8")).not.toMatch(/2FA|вход с кодом/i);
  });
});
