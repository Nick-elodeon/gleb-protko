import { beforeEach, describe, expect, it, vi } from "vitest";
import { TREND_GEOS, fetchSuggestions, resetSuggestCache } from "@/lib/content/d/trends";

const answer = (items: string[]) => ({ ok: true, status: 200, text: () => JSON.stringify(["q", items]) });

describe("niche suggestions", () => {
  beforeEach(() => resetSuggestCache());
  it("asks once per word and country, even for parallel calls, and remembers empty answers", async () => {
    const fetcher = vi.fn(async () => answer(["sauna riga", "sauna prices"] as string[])) as never;
    const [a, b] = await Promise.all([fetchSuggestions(["sauna"], "LV", fetcher), fetchSuggestions(["Sauna"], "LV", fetcher)]);
    expect(a[0].items).toContain("sauna riga");
    expect(b[0].items).toEqual(a[0].items);
    await fetchSuggestions(["sauna"], "LV", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await fetchSuggestions(["sauna"], "DE", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const none = vi.fn(async () => answer([])) as never;
    await fetchSuggestions(["zzzz"], "LV", none); await fetchSuggestions(["zzzz"], "LV", none);
    expect(none).toHaveBeenCalledTimes(1);
  });
  it("covers the markets of Social Assist, each with a search region", () => {
    for (const g of ["SE", "FR", "ES", "IT", "NL", "IE", "CA", "AU", "AE", "KZ"]) expect(TREND_GEOS[g]?.hl).toBeTruthy();
  });
});
