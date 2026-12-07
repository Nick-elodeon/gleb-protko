import type { MontageDoc } from "@/lib/video-editor/doc";
import type { MontageStyle } from "@/lib/montage/types";
import type { FrameSettings } from "@/lib/montage/frame";

export type EditorProps = {
  /** SA MG6: «монтаж по примеру» is on (MONTAGE_REFERENCE, on by default as on SA prod; needs a V2/V3 plan) */
  referenceEnabled?: boolean;
  /** SA CAP1: accurate caption text from the server (MONTAGE_CLOUD_ASR, on as on SA prod); `polarAllowed` = the owner switched it on for Polar without a tick */
  cloudAsr?: { enabled: boolean; polarAllowed: boolean };
  project: {
    id: string; title: string; business: "polar" | "homestory"; businessName: string; /** short business name for the chip in the top bar */ businessShort?: string; currentVersion: number; exportedVersion: number | null;
    exportAssetId: string | null; postId: string | null; sourceName: string | null; sourceBytes: number | null; archived: boolean;
  };
  doc: MontageDoc;
  canWrite: boolean;
  /** transcription: a Gemini key is connected; planner: a Claude key is ready. Without them the manual path is shown. */
  ai: { transcription: boolean; planner: boolean };
  brand: { voice: string; rules: string[] };
  /** Адрес исходного видео в материалах панели (ролик собран из видео в боте): редактор берёт файл оттуда, если в браузере его нет. */
  sourceUrl?: string | null;
  /** The brand style pack for video: montage style + output frame («Стиль бренда» resets the project to it). */
  brandStyle: { style: MontageStyle; frame: FrameSettings; label: string };
};
