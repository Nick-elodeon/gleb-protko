/**
 * Lab (package 3B). One import for pages, routes, the worker and other packages:
 *   createIdea / formulate / requestMove / recordMeasurement / writeReportDraft / applyDecision / saveLearning …
 * Importing it registers the entity `lab_item` and the approval kinds `lab.*` in this process.
 */
import { registerKind } from "../approvals";
import { LAB_KINDS } from "./kinds";
import "./entity";
import "./agents";
import "./rules";

for (const [kind, spec] of Object.entries(LAB_KINDS)) registerKind(kind, spec);

export * from "./types";
export * from "./verdict";
export { checkTransition, checkIdeaMove, type Target, type TransitionCheck } from "./transitions";
export { createIdea, patchIdea, mergeIdea, rejectIdea, createExperiment, patchExperiment, cancelExperiment, stripIdeaPrefix, dataFieldLabel } from "./experiments";
export { requestMove, moveApproved, liveVerdict, type MoveResult, type MoveOpts } from "./flow";
export { recordMeasurement, excludeDay, restoreDay, syncAuto, evaluate, refreshVerdict, measurementsOf } from "./measure";
export { writeReportDraft, writeDecisionDraft, applyDecision, saveLearning, suggestedDecision, reportsOf, latestReport, createPrepTasks, createMaterialDrafts, codeReportBody } from "./reports";
export { labMetric, metricOptions, baselineNow } from "./metrics";
export { migrateHypotheses, hasUnmigrated } from "./migrate";
export { resolveItemId, getItem, mayWrite, assertWrite } from "./core";
export { formulate, runLabAgent, openStep, applyOutput, LAB_AGENT_KEYS, type LabAgentKey, type LabRun } from "./agents";
export { loadBoard, loadLearnings, similarTo, itemCard, toCards, type Board, type BoardCard, type ItemCard, type Similar, type LearningCard } from "./board";
