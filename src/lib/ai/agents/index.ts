/** Agents of package 3A (registered on import of `@/lib/ai`). 3B/3C register theirs in their own modules. */
export { dailyBriefAgent, dailyBrief, briefText, validateBrief, DailyBriefInput, DailyBriefOutput, type DailyBrief } from "./daily-brief";
export { montagePlannerAgent, MontagePlannerInput, MONTAGE_PLANNER_RULES } from "./montage-planner";
// Wave 2 П5: ИИ-контур — комментарий владельца → правило.
export { feedbackToRuleAgent, FeedbackInput, FeedbackOutput, FEEDBACK_RULES } from "./feedback-to-rule";
// Package 5A (messaging and measurement agents). Registered on import of `@/lib/ai`, so «ИИ и бюджет» lists them.
export { inboundTriageAgent } from "@/lib/messaging/triage";
export { quoteDrafterAgent } from "@/lib/messaging/quote-draft";
export { measureParserAgent } from "@/lib/messaging/measure-parse";
export { threadSummaryAgent } from "@/lib/messaging/summary";
export { profileExtractorAgent } from "@/lib/messaging/profile";
export { receiptReaderAgent, ReceiptReaderInput, ReceiptReaderOutput, RECEIPT_RULES } from "./receipt-reader";
export { searchTermClassifierAgent } from "@/lib/ads/search-terms";
export { competitorDigestAgent } from "@/lib/competitors/digest";
export { videoEdlAgent, VideoEdlInput, VIDEO_EDL_RULES } from "@/lib/video-editor/edl-agent";
// S14 + ИИ: серые случаи отписки HomeStory (Polar — никогда).
export { unsubscribeIntentAgent } from "@/lib/messaging/unsubscribe-gray";
// «Расчёт смет» HomeStory: описание (текст / голосовое из бота) → черновик сметы.
export { estimateParserAgent } from "@/lib/estimates/parse";
// … and learns from the owner's corrections of those drafts (rules for the parser).
export { estimateLearnerAgent } from "@/lib/estimates/learn";
// … and the assistant that understands any free-form request to an estimate (proposal «было → стало», then «Применить»).
// «ИИ-ответ на первое сообщение» (16.12): первый ответ новой заявке и обучение на правках людей.
export { firstReplyAgent } from "@/lib/messaging/first-reply";
export { replyLearnerAgent } from "@/lib/messaging/reply-learn";
export { estimateAssistantAgent } from "@/lib/estimates/assistant";
// «Прайс для смет»: чтение PDF / фото прайса поставщика → строки на проверку (ничего не пишется само).
export { priceReaderAgent } from "@/lib/estimates/price-import";
