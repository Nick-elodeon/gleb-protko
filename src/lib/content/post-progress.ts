/**
 * Phase and percent of a post (story / post / Reels) that is being written, from its events (newest first).
 * The writer logs «generated» / «regenerated» when the texts are done, then the picture or the video is built (ends with
 * «rendered» / «needs_montage» and the status leaves «generating»). So: newest event is generated/regenerated → step 2, else step 1.
 */
export type PostPhase = { step: 1 | 2; of: 2; percent: number; phase: "text" | "build" };

export function postBuildPhase(events: readonly { type: string }[]): PostPhase {
  const top = events[0]?.type;
  return top === "generated" || top === "regenerated" ? { step: 2, of: 2, percent: 70, phase: "build" } : { step: 1, of: 2, percent: 25, phase: "text" };
}
