/**
 * SA parity (office/ui-carousel-review.md «Третья проверка»): the slides' alt texts go into the Meta publish payload like SA
 * meta-carousel-publisher — Instagram `alt_text` on every carousel item / single image, Facebook `alt_text_custom` on the photos;
 * a refused accessibility field never blocks the publication (the object is made again without it). Stories and Threads get none.
 * Publishing itself stays behind its flag: only the payload is checked here, on a fake Graph.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

let ad: typeof import("@/lib/content/publish/adapters"), ig: typeof import("@/lib/instagram"), http: typeof import("@/lib/content/publish/meta-http"), del: typeof import("@/lib/content/publish/deliveries");
beforeAll(async () => {
  ad = await import("@/lib/content/publish/adapters"); ig = await import("@/lib/instagram"); http = await import("@/lib/content/publish/meta-http"); del = await import("@/lib/content/publish/deliveries");
  ad.setMediaPreflight(false);
});
afterAll(() => { ad.setMediaPreflight(null); http.setMetaFetch(null); ig.setFetch((...a) => fetch(...a)); });

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const media = (n: number) => Array.from({ length: n }, (_, i) => ({ assetId: `a${i}`, kind: "image" as const, url: `https://cdn.test/${i}.jpg`, mime: "image/jpeg", bytes: 1000, width: 1080, height: 1350, durationSec: null }));
const hooks = () => ({ done: [] as string[], beforeSubmit: async () => undefined, onPublished: async () => undefined, onProgress: async () => undefined }) as never;
const composition = {
  language: "ru", artDirection: "", slides: [
    { number: 1, role: "hook", copy: { headline: "Тёплый вечер", body: "Уют за один вечер", alt: "Гостиная вечером, лампа у дивана" }, visual: { strategy: "typographic" } },
    { number: 2, role: "cta", copy: { headline: "Приходите", body: "Подберём свет" }, visual: { strategy: "typographic" } },
  ],
};

describe("alt texts in the Meta publish payload (SA meta-carousel-publisher)", () => {
  it("specFor: feed posts of Instagram / Facebook carry the slides' alt texts (own or derived); stories and Threads do not", () => {
    const spec = del.specFor({ format: "carousel", caption: "x", hashtags: [], composition } as never, "instagram", "feed", { media: media(2), cover: null });
    expect(spec.altTexts![0]).toBe("Гостиная вечером, лампа у дивана");
    expect(spec.altTexts![1]).toMatch(/^Приходите/);
    expect(del.specFor({ format: "carousel", caption: "x", hashtags: [], composition } as never, "facebook", "feed", { media: media(2), cover: null }).altTexts).toHaveLength(2);
    expect(del.specFor({ format: "carousel", caption: "x", hashtags: [], composition } as never, "instagram", "story", { media: media(2), cover: null }).altTexts).toBeUndefined();
    expect(del.specFor({ format: "carousel", caption: "x", hashtags: [], composition } as never, "threads", "feed", { media: media(2), cover: null }).altTexts).toBeUndefined();
    expect(del.specFor({ format: "reel", caption: "x", hashtags: [], composition: null } as never, "instagram", "feed", { media: media(1), cover: null }).altTexts).toBeUndefined();
  });

  it("Instagram carousel: every item container gets `alt_text`; a refused field is retried without it", async () => {
    const posts: { path: string; body: URLSearchParams }[] = [];
    let refuseOnce = true;
    ig.setFetch(async (url, init) => {
      const u = new URL(String(url));
      if (init?.method === "POST") {
        const body = new URLSearchParams(String(init.body)); posts.push({ path: u.pathname, body });
        if (u.pathname.endsWith("/media") && body.get("alt_text") && body.get("image_url")?.endsWith("/1.jpg") && refuseOnce) { refuseOnce = false; return json({ error: { message: "Invalid parameter", code: 100 } }, 400); }
        if (u.pathname.endsWith("/media_publish")) return json({ id: "IGPOST" });
        return json({ id: `c${posts.length}` });
      }
      if (u.searchParams.get("fields")?.includes("status_code")) return json({ status_code: "FINISHED" });
      return json({ permalink: "https://instagram.com/p/x" });
    });
    const spec = { network: "instagram", format: "feed", postFormat: "carousel", caption: "Привет", hashtags: [], media: media(3), cover: null, altTexts: ["Первый слайд", "Второй  слайд", ""] };
    const r = await ad.adapterFor("instagram").publish({ token: "T", externalId: "IG1", mode: "instagram" } as never, spec as never, hooks());
    expect(r.remoteIds).toEqual(["IGPOST"]);
    const items = posts.filter((p) => p.path.endsWith("/media") && p.body.get("is_carousel_item") === "true");
    expect(items.find((p) => p.body.get("image_url")!.endsWith("/0.jpg"))!.body.get("alt_text")).toBe("Первый слайд");
    // slide 2: refused with alt → created again without it (the publication goes on)
    const two = items.filter((p) => p.body.get("image_url")!.endsWith("/1.jpg"));
    expect(two.map((p) => p.body.get("alt_text"))).toEqual(["Второй слайд", null]);
    expect(items.find((p) => p.body.get("image_url")!.endsWith("/2.jpg"))!.body.has("alt_text")).toBe(false);
  });

  it("Facebook: unpublished photos carry `alt_text_custom`", async () => {
    const calls: { path: string; body: string }[] = [];
    http.setMetaFetch(async (url, init) => {
      const u = new URL(String(url)); calls.push({ path: u.pathname, body: String(init?.body ?? "") + u.search });
      if (u.pathname.endsWith("/photos")) return json({ id: `ph${calls.length}` });
      if (u.pathname.endsWith("/feed")) return json({ id: "P1_9" });
      return json({ permalink_url: "https://facebook.com/P1/posts/9", id: "P1_9" });
    });
    const spec = { network: "facebook", format: "feed", postFormat: "carousel", caption: "Привет", hashtags: [], media: media(2), cover: null, altTexts: ["Первый слайд", "Второй слайд"] };
    await ad.adapterFor("facebook").publish({ token: "PT", externalId: "P1", mode: "facebook" } as never, spec as never, hooks());
    const photos = calls.filter((c) => c.path.endsWith("/photos"));
    expect(photos).toHaveLength(2);
    expect(photos.every((c) => /alt_text_custom/.test(c.body))).toBe(true);
    expect(decodeURIComponent(photos[0]!.body.replace(/\+/g, " "))).toContain("Первый слайд");
  });
});
