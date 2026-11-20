import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CabinetsByBusiness } from "@/components/marketing/cabinets-by-business";

const now = Date.parse("2026-11-20T14:00:00Z");
describe("Кабинеты по компаниям", () => {
  it("Polar и HomeStory отдельно; непривязанный — в своём блоке; устаревшие помечены", () => {
    const html = renderToStaticMarkup(<CabinetsByBusiness now={now} cabinets={[
      { platform: "meta", name: "HomeStory", externalId: "act_1", defaultBusiness: "homestory", syncEnabled: true, syncState: { today: { at: "2026-11-20T12:00:00Z", ok: true } } },
      { platform: "google", name: "Google Ads 273", externalId: "2", defaultBusiness: "homestory", syncEnabled: true, syncState: { script: { at: "2026-11-18T19:00:00Z", ok: true } } },
      { platform: "meta", name: "Старый", externalId: "act_3", defaultBusiness: null, syncEnabled: false, syncState: null },
    ]} pages={[{ channel: "instagram", name: "polar_recovery_club", business: "polar" }]} />);
    expect(html).toContain("Polar Recovery Club");
    expect(html).toContain("Instagram @polar_recovery_club");
    expect(html).toContain("данные идут");
    expect(html).toContain("не обновляется с 18 нояб.");
    expect(html).toContain("Не привязаны — данные не читаются");
    expect(html).toContain("Рекламных кабинетов нет.");
  });
});
