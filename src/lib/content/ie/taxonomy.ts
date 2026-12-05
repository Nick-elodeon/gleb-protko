/**
 * Idea engine dictionaries (ported from Social Assist docs/design/IDEA-ENGINE.md §C.1). Plain constants, no imports: the schema, the prompt,
 * the scores and the UI copy all key off these lists. Adding a value is additive; never rename a stored value.
 */

export const IE_POLICY_VERSION = 2 as const;
export const IE_SCORE_FORMULA = 'scoreV1' as const;
/** Version of the panel's idea engine prompt text inside policy 2. A new text is a new number; stored ideas keep theirs. */
export const IE_TEXT_VERSION = 1;

export const ideaNetworks = ['instagram', 'facebook', 'threads'] as const;
export type IdeaNetwork = typeof ideaNetworks[number];

export const instagramFormats = ['carousel', 'reel', 'photo', 'story'] as const;
export const facebookFormats = ['post', 'carousel', 'reel'] as const;
/** Same seven kinds as the Threads week (src/lib/content/threads-rules.ts threadsPostKinds; a test keeps them equal). */
export const ideaThreadsKinds = ['question', 'tip', 'opinion', 'poll', 'story', 'photo', 'light'] as const;

export const hookTypes = ['choice_ab', 'mistake_n1', 'unpopular_opinion', 'myth_vs_truth', 'number_surprise', 'mini_story', 'how_to_fast', 'before_after', 'question_pain', 'behind_scenes', 'checklist', 'comparison_price'] as const;
export const motives = ['save_money', 'save_time', 'avoid_mistake', 'status_taste', 'comfort_safety', 'belonging', 'curiosity', 'fix_pain'] as const;
export const awarenessLevels = ['unaware', 'problem', 'solution', 'product', 'most'] as const;
/** STEPPS (Berger). */
export const triggerKinds = ['social_currency', 'trigger', 'emotion', 'public', 'practical', 'story'] as const;
/** No `sadness` as a target: it is shared less often. */
export const emotionKinds = ['awe', 'humor', 'anger', 'anxiety', 'joy', 'pride', 'curiosity'] as const;
export const ctaKinds = ['reply', 'save', 'send', 'visit', 'dm', 'ask_price', 'none'] as const;
export const proofKinds = ['real_photo', 'catalog_price', 'customer_question', 'how_to_step', 'own_experience', 'none'] as const;
export const riskKinds = ['claims_unverified', 'price_unknown', 'competitor_mention', 'regulated', 'repeats_recent', 'needs_real_photo', 'low_fit_with_brand_voice'] as const;
export const buyingPowers = ['budget', 'mid', 'premium', 'mixed', 'unknown'] as const;
export const priceSensitivities = ['low', 'mid', 'high'] as const;
/** Plan mix roles (60 / 25 / 15). Without own leaders (IE3) «pattern» means a proven hook pattern from the playbook or brand knowledge. */
export const mixRoles = ['pattern', 'base', 'experiment'] as const;

/** About 40 universal topic classes: they say what the post is about without naming a brand or a product. */
export const topicClasses = [
  'diy_howto', 'price_value', 'seasonal', 'myth', 'comparison', 'new_arrival', 'common_mistakes', 'inspiration', 'behind_scenes', 'customer_story',
  'care_maintenance', 'safety', 'eco', 'gift', 'sale', 'trend_reaction', 'local_event', 'faq', 'before_after', 'checklist',
  'size_fit', 'materials', 'style_guide', 'color_choice', 'lighting_tips', 'space_saving', 'budget_tips', 'premium_pick', 'installation', 'warranty_service',
  'brand_story', 'team', 'process', 'delivery', 'review', 'seasonal_prep', 'holiday', 'product_spotlight', 'collection', 'other',
] as const;

export type HookType = typeof hookTypes[number];
export type Motive = typeof motives[number];
export type Awareness = typeof awarenessLevels[number];
export type TriggerKind = typeof triggerKinds[number];
export type EmotionKind = typeof emotionKinds[number];
export type CtaKind = typeof ctaKinds[number];
export type ProofKind = typeof proofKinds[number];
export type RiskKind = typeof riskKinds[number];
export type BuyingPower = typeof buyingPowers[number];
export type PriceSensitivity = typeof priceSensitivities[number];
export type MixRole = typeof mixRoles[number];
export type TopicClass = typeof topicClasses[number];

/** Old three-step stage → awareness level (doc §C.1). */
export const awarenessFromStage: Record<'awareness' | 'consideration' | 'decision', Awareness> = { awareness: 'problem', consideration: 'solution', decision: 'most' };

export const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);

/** 60 / 25 / 15 split of `count` ideas. At least one experiment from 4 ideas on; the rest are patterns. */
export function mixCounts(count: number): Record<MixRole, number> {
  const total = Math.max(0, Math.floor(count));
  const experiment = total >= 4 ? Math.max(1, Math.round(total * 0.15)) : 0;
  const base = total >= 3 ? Math.max(1, Math.round(total * 0.25)) : 0;
  return { pattern: Math.max(0, total - experiment - base), base, experiment };
}

// ---------------------------------------------------------------------------------------------------------------------
// Panel formats (`post_format`: story | post | carousel | reel) ↔ idea engine channels.

export type PanelFormat = "story" | "post" | "carousel" | "reel";
/** The Instagram format of a panel idea: a single-image «post» is an Instagram photo post. */
export const instagramFormatOf = (format: PanelFormat): typeof instagramFormats[number] => (format === "post" ? "photo" : format);
/** Comparable group of a published post (outcomes, own data). Carousels and photos share the Instagram feed: the synced media type does not tell them apart. */
export const measureFormatOf = (network: IdeaNetwork, format: string): string => {
  if (network === "facebook") return "post";
  if (network === "threads") return "post";
  return format === "reel" ? "reel" : format === "story" ? "story" : "feed";
};
