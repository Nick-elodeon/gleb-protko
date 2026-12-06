/**
 * MONTAGE-GENRES MG5: which published Reels is this exported montage? Pure functions, no I/O, no model.
 * The client confirms with ONE tap, so the matcher only has to propose the most likely Reels well:
 *  - time: the Reels must be published after the export (a few minutes of clock skew allowed) and within 14 days of it; sooner is likelier;
 *  - words: the caption of the Reels against a bag of word hashes of the speech (`wordSig`). The row never holds words, only 20-bit hashes of
 *    distinct longer words, enough to recognise «the same topic» and not enough to read the speech back.
 * Nothing here talks to Meta.
 */
export const LINK_WINDOW_DAYS = 14;
const SKEW_MS = 5 * 60_000;
const HOUR = 3_600_000;
export const LINK_MIN_SCORE = 0.3;
export const SIG_MAX = 60;

const WORD = /[\p{L}\p{N}]{4,}/gu;
/** FNV-1a, 32 bit, folded to 20 bits. */
export function hashWord(word: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) { h ^= word.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h & 0xfffff;
}
/** Distinct hashes of the words of 4+ letters, most frequent first (ties: first seen), at most SIG_MAX. */
export function wordSignature(text: string): number[] {
  const counts = new Map<number, number>();
  for (const match of text.toLowerCase().matchAll(WORD)) { const h = hashWord(match[0]); counts.set(h, (counts.get(h) ?? 0) + 1); }
  return [...counts.entries()].map(([h, n], i) => ({ h, n, i })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, SIG_MAX).map(item => item.h);
}
/** Share of the caption's distinct words that the speech also uses (the caption is usually the shorter text); null when either side has too little. */
export function captionOverlap(sig: readonly number[], caption: string | null | undefined): number | null {
  const cap = new Set(wordSignature(caption ?? ''));
  if (cap.size < 3 || sig.length < 5) return null;
  const mine = new Set(sig);
  let hit = 0;
  for (const h of cap) if (mine.has(h)) hit++;
  return hit / Math.min(cap.size, 12);
}

export type ReelCandidate = { id: string; permalink: string | null; thumbnailUrl: string | null; timestamp: Date; caption: string | null; productType: string | null; mediaType: string | null };
export type LinkRun = { planId: string; exportedAt: Date; wordSig: readonly number[]; declined: readonly string[] };

export const isReel = (media: Pick<ReelCandidate, 'productType' | 'mediaType'>) => media.productType === 'REELS' || media.mediaType === 'VIDEO';

/** 0..1 or null when this Reels cannot be this montage at all. */
export function linkScore(run: LinkRun, reel: ReelCandidate): number | null {
  if (!isReel(reel) || run.declined.includes(reel.id)) return null;
  const dt = reel.timestamp.getTime() - run.exportedAt.getTime();
  if (dt < -SKEW_MS || dt > LINK_WINDOW_DAYS * 24 * HOUR) return null;
  const hours = Math.max(0, dt) / HOUR;
  const time = 1 / (1 + hours / 48);
  const words = captionOverlap(run.wordSig, reel.caption);
  if (words !== null && words === 0 && hours > 72) return null;
  return Math.round((words === null ? 0.8 * time : 0.45 * time + 0.55 * Math.min(1, words)) * 1000) / 1000;
}

export type LinkProposal = { planId: string; reel: ReelCandidate; score: number };
/** Best one-to-one pairing of runs and Reels (greedy by score); a Reels already confirmed for another montage is never offered. */
export function proposeLinks(runs: readonly LinkRun[], reels: readonly ReelCandidate[], taken: ReadonlySet<string> = new Set()): LinkProposal[] {
  const pairs: LinkProposal[] = [];
  for (const run of runs) for (const reel of reels) {
    if (taken.has(reel.id)) continue;
    const score = linkScore(run, reel);
    if (score !== null && score >= LINK_MIN_SCORE) pairs.push({ planId: run.planId, reel, score });
  }
  pairs.sort((a, b) => b.score - a.score || a.reel.timestamp.getTime() - b.reel.timestamp.getTime() || a.planId.localeCompare(b.planId));
  const usedRun = new Set<string>(), usedReel = new Set<string>(), out: LinkProposal[] = [];
  for (const pair of pairs) {
    if (usedRun.has(pair.planId) || usedReel.has(pair.reel.id)) continue;
    usedRun.add(pair.planId); usedReel.add(pair.reel.id); out.push(pair);
  }
  return out;
}

/** The candidate as it is stored in `MontageRun.linkCandidate` (no caption, no text of the post). */
export type StoredCandidate = { remoteId: string; permalink: string | null; thumbnailUrl: string | null; publishedAt: string; score: number };
export const storedCandidate = (proposal: LinkProposal): StoredCandidate => ({ remoteId: proposal.reel.id, permalink: proposal.reel.permalink, thumbnailUrl: proposal.reel.thumbnailUrl, publishedAt: proposal.reel.timestamp.toISOString(), score: proposal.score });
export function readCandidate(value: unknown): StoredCandidate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const url = (x: unknown) => typeof x === 'string' && /^https:\/\//u.test(x) && x.length <= 2000 ? x : null;
  if (typeof v.remoteId !== 'string' || !/^\d{5,40}$/u.test(v.remoteId) || typeof v.publishedAt !== 'string' || Number.isNaN(Date.parse(v.publishedAt))) return null;
  return { remoteId: v.remoteId, permalink: url(v.permalink), thumbnailUrl: url(v.thumbnailUrl), publishedAt: v.publishedAt, score: typeof v.score === 'number' ? v.score : 0 };
}
