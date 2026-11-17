/**
 * Runs once when the Next.js server starts (Node runtime only). Subscribes the auto-task rules (lib/crm/rules.ts) to the
 * CRM event bus, so `emit("quote_sent" | "order_stage" | ...)` from any API route creates the tasks.
 * The worker registers the same rules in ensureDefaultAutomations().
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Production refuses to keep client files on the container disk (SPEC §9.3); see storageStartProblem().
    const { storageStartProblem } = await import("./lib/storage");
    const problem = process.env.NEXT_PHASE !== "phase-production-build" ? storageStartProblem() : null;
    if (problem) {
      console.error(`[start] ${problem}`);
      process.exit(1);
    }
    // M0-2: secrets encrypted with AUTH_SECRET in production — a loud warning (not fatal until ENCRYPTION_KEYS is set in Railway).
    const { encryptionStartProblem } = await import("./lib/crypto");
    const enc = process.env.NEXT_PHASE !== "phase-production-build" ? encryptionStartProblem() : null;
    if (enc) console.error(`[start] ВНИМАНИЕ: ${enc}`);
    const { registerRules } = await import("./lib/crm/rules");
    registerRules();
  }
}
