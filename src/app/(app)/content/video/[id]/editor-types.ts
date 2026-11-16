import type { MontageDoc } from "@/lib/video-editor/doc";

export type EditorProps = {
  project: {
    id: string; title: string; business: "polar" | "homestory"; businessName: string; currentVersion: number; exportedVersion: number | null;
    exportAssetId: string | null; postId: string | null; sourceName: string | null; sourceBytes: number | null; archived: boolean;
  };
  doc: MontageDoc;
  canWrite: boolean;
  /** transcription: a Gemini key is connected; planner: a Claude key is ready. Without them the manual path is shown. */
  ai: { transcription: boolean; planner: boolean };
  brand: { voice: string; rules: string[] };
};
