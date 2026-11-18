/**
 * Engine public API (wave 2A contract):
 *   defineRule(def)                — register a process (src/lib/engine/rules/*)
 *   emit(tx, name, payload)        — producers (src/lib/mutate.ts); emitEvent(tx, …) for wave 2 names (./events)
 *   drainEngine()                  — dispatch the queue now (tests, ENGINE_INLINE)
 *   kickEngine()                   — after a producer's transaction: drains in ENGINE_INLINE mode, otherwise no-op (worker polls 2 s)
 *   ENGINE_INLINE()                — `process.env.ENGINE_INLINE === "1"`
 *   runSweeps(now)                 — collectors (worker: every minute)
 *   ensureEngineRules()            — seed automation_rules (one-time migration of settings.rules / automations)
 *   setRuleEngine(key, on)         — switch one rule legacy ↔ engine
 *   ruleConfig(key) / updateRule() — level, params, enabled for «Автопилот» (2C)
 *   allRules()                     — the registry (titles, levels, requirements) for «Автопилот»
 */
import "./rules/migrated";
import "./rules/native";
import "../metrics/rules";
import "../lab/rules";
import "../quote-rules";
import "../feedback/rules";
import "../health/rules";
import "../content/rules";
import "../messaging/rules";
import "../marketing/cards/rule";
import "../competitors/rule";
import "../ads/protect/rules";
import "./consumers";

export { defineRule, allRules, getRule, ruleConfig, updateRule, setRuleEngine, ensureEngineRules } from "./registry";
export type { RuleDef, RuleConfig, RunOutcome, EventRow } from "./registry";
export { drainEngine, dispatchBatch, kickEngine, ENGINE_INLINE, retryRun, runRuleSweeps, requeueStaleRuns, MAX_ATTEMPTS, POLL_MS } from "./dispatcher";
export { runSweeps } from "./sweeps";
export { emitEvent, emit } from "./events";
export type { EngineEvents, AnyEventName } from "./events";
export { engineOwns, engineReady, LEGACY_RULE_KEYS } from "./flags";
export { LEVEL_WORDS, gateMessage } from "./actions";
export { sweepDeletedFiles } from "./files";
export { defineConsumer } from "./consumers";
