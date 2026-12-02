import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq, and } from "drizzle-orm";

const calls: string[] = [];
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  askJson: async (c: { messages: { content: string }[] }) => {
    calls.push(c.messages[0].content);
    const lines = (c.messages[0].content.match(/^\d+\. .*$/gmu) ?? []).map((l) => l.replace(/^\d+\. /u, ""));
    return { text: JSON.stringify({ lines: lines.map((l) => `LV ${l}`) }), stopReason: "end_turn", costCents: 0, aiRunId: null, model: "m" };
  },
}));

import { db, schema } from "@/lib/db";
import { resetDb } from "./setup-db";
import { translateCaptions } from "@/lib/video-editor/translate-captions";
import { cardTexts } from "@/lib/video-editor/caption-text";
import { STYLE_PRESETS } from "@/lib/montage/styles";
import { parseDoc } from "@/lib/video-editor/doc";

const style = STYLE_PRESETS.case();

describe("subtitles in another language for every video (DB, AI mocked)", () => {
  let pid = "";
  beforeAll(async () => {
    await resetDb();
    const doc = {
      duration: 10, speechLanguage: "ru", cuts: [{ start: 4, end: 5 }], overlays: [], zooms: [], captionOff: [], style,
      words: [{ id: 0, text: "Так,", start: 0, end: 0.4 }, { id: 1, text: "честный", start: 0.4, end: 0.8 }, { id: 2, text: "обзор.", start: 0.8, end: 1.2 }, { id: 3, text: "Всё", start: 2, end: 2.3 }, { id: 4, text: "работает.", start: 2.3, end: 2.9 }],
      cards: [{ id: "a", from: 0, to: 2, start: 0, end: 1.2 }, { id: "b", from: 3, to: 4, start: 2, end: 2.9 }],
      anims: [{ name: "Hook", label: "Хук", start: 0, end: 2, fullscreen: false, props: { words: ["ЧЕСТНЫЙ", "ОБЗОР"], dur: 2 } }],
    };
    const ok = parseDoc(doc); if (!ok.ok) throw new Error(ok.error);
    const [p] = await db().insert(schema.videoProjects).values({ business: "homestory", title: "t", currentVersion: 1, durationSec: 10, speechLanguage: "ru" }).returning();
    await db().insert(schema.videoVersions).values({ projectId: p.id, version: 1, doc, source: "import" });
    pid = p.id;
  });
  const current = async () => {
    const [p] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.id, pid));
    const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, pid), eq(schema.videoVersions.version, p.currentVersion)));
    return v.doc as { speechLanguage: string; captionLanguage?: string; cuts: unknown; cards: unknown; words: { text: string; start: number }[]; anims: { props: Record<string, unknown> }[]; tracks: Record<string, unknown> };
  };
  it("RU speech → LV subtitles: new version, speech stays RU, cuts/cards/timings/plaque layout unchanged, both tracks stored", async () => {
    const before = await current();
    const r = await translateCaptions(pid, "lv", null);
    expect(r.version).toBe(2);
    const d = await current();
    expect(d.speechLanguage).toBe("ru");
    expect(d.captionLanguage).toBe("lv");
    expect(d.cuts).toEqual(before.cuts);
    expect(d.cards).toEqual(before.cards);
    expect(d.words.map((w) => w.start)).toEqual(before.words.map((w) => w.start));
    expect(cardTexts(d as never).join(" ")).toContain("LV");
    expect(JSON.stringify(d.anims[0].props.words)).toContain("LV");
    expect(Object.keys(d.tracks).sort()).toEqual(["lv", "ru"]);
    expect(calls).toHaveLength(1);
  });
  it("switching back to RU and again to LV uses the stored tracks, no AI call", async () => {
    await translateCaptions(pid, "ru", null);
    let d = await current();
    expect(cardTexts(d as never)).toEqual(["Так, честный обзор.", "Всё работает."]);
    expect(d.anims[0].props.words).toEqual(["ЧЕСТНЫЙ", "ОБЗОР"]);
    await translateCaptions(pid, "lv", null);
    d = await current();
    expect(cardTexts(d as never).join(" ")).toContain("LV");
    expect(calls).toHaveLength(1);
  });
});
