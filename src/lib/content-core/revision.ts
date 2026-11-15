/**
 * Exact slide copy revision marker (from Social Assist `library-copy.ts`): a machine block the composer recognises as
 * «replace slide N text exactly», so a local edit needs no model call (`applyExactSlideCopyRevision`).
 */
export function slideCopyRevisionInstruction(slideNumber: number, headline: string, body: string) {
  const exactBlock = `<social-assist-exact-slide-copy-v1>\n${JSON.stringify({ slideNumber, headline: headline.trim(), body: body.trim() }).replace(/<(?=\/?social-assist-exact-slide-copy-v1>)/giu, '\\u003c')}\n</social-assist-exact-slide-copy-v1>`;
  return exactBlock;
}
