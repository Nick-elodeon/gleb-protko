/** Mic button hidden when speech recognition is off, drop zone of the empty estimate, photo card on the list. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { MicButton, insertAt, pickMime } from "@/components/ui/mic-button";
import { EmptyPhotoZone } from "@/components/estimates/editor";
import { EstimatesList } from "@/components/estimates/list";

describe("voice + photo UI", () => {
  it("MicButton draws nothing until the server says speech recognition is on (hidden, not broken)", () => {
    expect(renderToStaticMarkup(<MicButton onText={() => {}} business="homestory" />)).toBe("");
  });
  it("insertAt: at the cursor with spaces, or appended", () => {
    expect(insertAt("привет мир", "тюль", 6, 6)).toEqual({ value: "привет тюль мир", caret: 11 });
    expect(insertAt("окно", "2 на 3").value).toBe("окно 2 на 3");
    expect(insertAt("", "раз").value).toBe("раз");
  });
  it("pickMime is empty without MediaRecorder (server)", () => { expect(pickMime()).toBe(""); });
  it("empty estimate: a big drop zone with a picker (camera or gallery)", () => {
    const html = renderToStaticMarkup(<EmptyPhotoZone onFiles={() => {}} />);
    expect(html).toContain("Перетащите фото эскиза или нажмите, чтобы выбрать или снять фото");
    expect(html).not.toContain("capture=");
    expect(html).toContain('accept="image/*');
  });
  it("estimates list: «Сделать смету» card has the photo button and drop target, no vendor name", () => {
    const html = renderToStaticMarkup(<EstimatesList initial={[]} canWrite />);
    expect(html).toContain("Добавить фото эскиза");
    expect(html).toContain("data-photo-drop");
    expect(html).not.toContain("capture=");
    expect(html).not.toMatch(/claude|anthropic|openai/i);
  });
});
