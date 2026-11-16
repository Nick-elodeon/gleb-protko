export const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
let cutSeq = 0;
export const newCutId = () => `cut-${Date.now().toString(36)}${(cutSeq++).toString(36)}`;
