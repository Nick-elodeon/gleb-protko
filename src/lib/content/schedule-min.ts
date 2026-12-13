/**
 * Redesign 13.12: ONE minimum lead for a planned publication, the same for every screen (post editor, carousel «Когда выпустить?»,
 * calendar quick choices) and for the server (a move of a planned post, an approval for a chosen time). It was 2 minutes in the editor
 * and 10 in the calendar / API. Client-safe (no imports).
 */
export const SCHEDULE_MIN_LEAD_MIN = 10;
export const SCHEDULE_MIN_LEAD_MS = SCHEDULE_MIN_LEAD_MIN * 60_000;
