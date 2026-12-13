import { describe, expect, it } from "vitest";
import { normalizePlan, orderedPhotos, planMachineLines, roughBriefPlan, movePhotoToSlide } from "@/lib/content/carousel/brief-plan";
import { newCarouselHref, studioCarouselRedirect } from "@/lib/content/carousel/quick-start";
import { movePick } from "@/components/content/carousel/carousel-brief";

const A = "00000000-0000-4000-8000-00000000000a", B = "00000000-0000-4000-8000-00000000000b", C = "00000000-0000-4000-8000-00000000000c";
const photos = [{ assetId: A, description: "Лаунж с диванами" }, { assetId: B, description: "Купель с паром на улице" }, { assetId: C, description: "Подарочная карта на столе" }];

describe("«Что сделать» → builder input", () => {
  it("slide count and photo assignment by description come out of the text", () => {
    const p = roughBriefPlan("5 слайдов про подарочную карту, первым — фото с купелью, последний слайд — фото карты, текст на латышском, призыв записаться", photos);
    expect(p.slides).toBe(5);
    expect(p.photoBySlide[0]).toBe(B);
    expect(p.photoBySlide[4]).toBe(C);
    expect(p.language).toBe("lv");
    expect(p.cta).toMatch(/записаться/u);
    // the builder gets the photos in slide order and the plan lines
    expect(orderedPhotos([A, B, C], p)[0]).toBe(B);
    expect(planMachineLines(p)).toContain("Ровно 5 слайдов");
    expect(planMachineLines(p)).toContain(`Слайд 1: фото ${B}`);
  });
  it("a brief without photos still works (brand design)", () => {
    const p = roughBriefPlan("3 слайда о новых часах работы", []);
    expect(p.slides).toBe(3);
    expect(p.photoBySlide).toEqual([]);
    expect(orderedPhotos([], p)).toEqual([]);
  });
  it("unknown photos are dropped, the count is bounded", () => {
    const p = normalizePlan({ slides: 40, photoBySlide: ["x", A, A], language: "de" }, photos);
    expect(p).toEqual({ slides: 10, photoBySlide: [null, A], language: null, tone: null, cta: null });
  });
  it("a tap moves a photo to another slide; ←/→ reorders the pick", () => {
    const p = movePhotoToSlide({ slides: 3, photoBySlide: [], language: null, tone: null, cta: null }, [A, B, C], A, 2);
    expect(orderedPhotos([A, B, C], p).slice(0, 2)).toEqual([B, A]);
    expect(movePick([A, B, C], 2, 0)).toEqual([C, A, B]);
  });
});

describe("every carousel start lands on the one screen", () => {
  it("studio carousel links redirect, hand-offs stay", () => {
    expect(studioCarouselRedirect({ format: "carousel" })).toBe("/content/carousel/new");
    expect(studioCarouselRedirect({ format: "carousel", again: A, biz: "polar" })).toBe(`/content/carousel/new?biz=polar&again=${A}`);
    expect(studioCarouselRedirect({ format: "carousel", autostart: "1" })).toBeNull();
    expect(studioCarouselRedirect({ format: "carousel", advanced: "1" })).toBeNull();
    expect(studioCarouselRedirect({ format: "post" })).toBeNull();
    expect(newCarouselHref({ again: B })).toBe(`/content/carousel/new?again=${B}`);
  });
});
