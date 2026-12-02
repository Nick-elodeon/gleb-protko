import { describe, expect, it } from "vitest";
import { VIDEO_CHANGE_RE } from "@/lib/video-editor/service";

describe("Reels: video changes go to the montage, never to a text redo", () => {
  it.each(["сделай титры на латышском", "переведи субтитры", "обрежь начало", "добавь музыку", "сделай ролик короче", "убери плашку"])("%s → montage", (s) => {
    expect(VIDEO_CHANGE_RE.test(s)).toBe(true);
  });
  it.each(["короче подпись", "добавь призыв записаться", "другой заголовок обложки", "больше хэштегов"])("%s → text redo", (s) => {
    expect(VIDEO_CHANGE_RE.test(s)).toBe(false);
  });
});
