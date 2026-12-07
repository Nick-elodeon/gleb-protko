/**
 * SA CAP1 + CAP1.1 (как на проде SA: MONTAGE_CLOUD_ASR=1, проверка чисел включена): точный текст титров по кускам звука, модели и промпты SA,
 * числа перепроверяются второй моделью; если ИИ недоступен (402/квота/ключ) — стабильный ответ UNAVAILABLE, редактор оставляет текст браузера.
 * Polar: только с галочкой согласия или флагом владельца.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { cleanTranscript, montageAsrPrompt, parseSpokenNumbers, reconcileNumbers, transcribePiece, MONTAGE_ASR_AGENT, montageCloudAsrEnabled, polarCloudAsrAllowed, MontageAsrError } from "@/lib/video-editor/montage-asr";
import { encodeWav, plausibleText, planChunks } from "@/lib/montage/cloud-asr";
import { readWavHeader } from "@/lib/montage/cloud-asr-shared";

const ctx = { business: "homestory" as const, projectId: "11111111-1111-4111-8111-111111111111", userId: null, wav: Buffer.from(encodeWav(new Float32Array(16_000))), seconds: 1, language: "lv" as const };

describe("CAP1 (SA)", () => {
  it("включено по умолчанию; Polar — только флагом владельца (галочек нет с 06.12, согласие из браузера не открывает облако)", () => {
    expect(montageCloudAsrEnabled({} as NodeJS.ProcessEnv)).toBe(true);
    expect(montageCloudAsrEnabled({ MONTAGE_CLOUD_ASR: "0" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(polarCloudAsrAllowed({} as NodeJS.ProcessEnv)).toBe(false);
    const route = readFileSync("src/app/api/video/projects/[id]/transcript/route.ts", "utf8");
    expect(route).toContain('if (!cloudAudioAllowedFor(project.business)) throw new HttpError(403, "CONSENT_REQUIRED")');
    expect(route).not.toMatch(/m\.consent/u);
  });
  it("промпт SA дословно, бренд — только для написания", () => {
    const p = montageAsrPrompt({ language: "lv", brand: { name: "HomeStory", terms: ["blekauts"] }, draft: "aizkari", part: { index: 1, count: 3 } });
    expect(p.split("\n")[0]).toBe("Transcribe the speech in the attached audio verbatim. The spoken language is Latvian.");
    expect(p).toContain("- This audio is part 2 of 3 of one longer recording");
    expect(p).toContain("Spellings this brand has confirmed: blekauts");
    expect(p).toContain("(trust the audio, not the draft):\naizkari");
    expect(cleanTranscript("```\nTranscript: Sveiki  visi\n```")).toBe("Sveiki visi");
  });
  it("числа: вторая модель исправляет цифру один-к-одному, большинство несовпадений не трогает", () => {
    expect(parseSpokenNumbers('{"numbers":[{"spoken":"piecpadsmitajam","digits":"15"}]}')).toEqual(["15"]);
    expect(reconcileNumbers("līdz 5. decembrim", ["15"])).toEqual({ text: "līdz 15. decembrim", changed: 1 });
    expect(reconcileNumbers("no 11,95 līdz 20", ["11.95", "20"]).changed).toBe(0);
    expect(reconcileNumbers("1 2 3", ["7", "8", "9"]).changed).toBe(0);
  });
  it("кусок: модели SA (3.5 Flash + 3.1 Pro для чисел), temperature 0; недоступность → UNAVAILABLE", async () => {
    const ask = vi.fn(async (c: { model: string }) => ({ text: c.model.includes("pro") ? '{"numbers":[{"spoken":"x","digits":"15"}]}' : "Akcija līdz 5. decembrim", aiRunId: "r", costCents: 0, model: c.model }));
    const r = await transcribePiece(ctx, ask as never);
    expect(r).toEqual({ text: "Akcija līdz 15. decembrim", numbersChanged: 1 });
    const models = ask.mock.calls.map((c) => (c[0] as { model: string; temperature: number; agentKey: string }));
    expect(models.map((m) => m.model).sort()).toEqual(["gemini-3.1-pro-preview", "gemini-3.5-flash"]);
    expect(models.every((m) => m.temperature === 0 && m.agentKey === MONTAGE_ASR_AGENT)).toBe(true);
    const broke = vi.fn(async () => { throw new Error("Gemini HTTP 402 RESOURCE_EXHAUSTED"); });
    await expect(transcribePiece(ctx, broke as never)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(MontageAsrError).toBeDefined();
  });
  it("браузерная часть SA: WAV 16 кГц, куски ≤100 с по паузам, правдоподобие ответа", () => {
    expect(readWavHeader(encodeWav(new Float32Array(32_000)))?.seconds).toBe(2);
    const words = Array.from({ length: 300 }, (_, i) => ({ id: i, text: "w", start: i * 0.5, end: i * 0.5 + 0.3 }));
    const chunks = planChunks(words, 150);
    expect(chunks.length).toBe(2);
    expect(chunks.every((c) => c.end - c.start <= 100)).toBe(true);
    expect(plausibleText("viens divi trīs četri", 4)).toBe(true);
    expect(plausibleText("viens", 10)).toBe(false);
  });
  it("редактор: таймкоды из браузера, текст с сервера, при сбое — текст браузера с пометкой", () => {
    const ed = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(ed).toContain("refineCaptionWords(words, waveNow");
    expect(ed).toContain("startEarlyTranscript(w,");
    expect(ed).toContain("cloudCaptionWords(w,");
    expect(ed).toContain("Точный текст титров сейчас недоступен");
  });
});
