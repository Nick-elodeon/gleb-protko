/**
 * Runs once when the Next.js server starts (Node runtime only). Subscribes the auto-task rules (lib/crm/rules.ts) to the
 * CRM event bus, so `emit("quote_sent" | "order_stage" | ...)` from any API route creates the tasks.
 * The worker registers the same rules in ensureDefaultAutomations().
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerRules } = await import("./lib/crm/rules");
    registerRules();
  }
}
