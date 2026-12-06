/* Social Assist src/server/plan-v2-schema.ts (helpers + channel) and src/server/plan-two-step-schema.ts, copied as is. */
/**
 * Structured-output schema for the policy 2 plan (output_config.format json_schema).
 * A 16-idea answer is ~17 KB of JSON; free-form text broke once on an unescaped quote (2026-12-02),
 * so the API is asked to guarantee valid JSON. The top level must be an object: {"ideas": [...]}.
 * Only keywords structured outputs support: type, enum, properties, required, items, additionalProperties, anyOf.
 * Lengths and ranges stay in normalizePlanV2 (the schema cannot carry them).
 */
export const str = { type: 'string' } as const;
const strOrNull = { anyOf: [{ type: 'string' }, { type: 'null' }] } as const;
export const int = { type: 'integer' } as const;
export const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const oneOf = (...values: string[]) => ({ type: 'string', enum: values });

export const channel = {
  anyOf: [
    obj({ network: oneOf('instagram'), format: oneOf('carousel', 'reel', 'photo', 'story'), text: str }),
    obj({ network: oneOf('facebook'), format: oneOf('post', 'carousel', 'reel'), text: str }),
    obj({
      network: oneOf('threads'), kind: oneOf('question', 'tip', 'opinion', 'poll', 'story', 'photo', 'light'), text: str, topicTag: str,
      pollOptions: { anyOf: [{ type: 'array', items: str }, { type: 'null' }] }, photoBrief: strOrNull, replyIdea: str,
    }),
  ],
};


/**
 * Structured-output schemas of the two-step plan (IE2.5). Same keyword limits as plan-v2-schema.ts: only type, enum, properties, required,
 * items, additionalProperties, anyOf; top level an object; lengths and ranges are enforced afterwards by the normalisers.
 */
const target = {
  anyOf: [
    obj({ network: oneOf('instagram'), format: oneOf('carousel', 'reel', 'photo', 'story') }),
    obj({ network: oneOf('facebook'), format: oneOf('post', 'carousel', 'reel') }),
    obj({ network: oneOf('threads'), kind: oneOf('question', 'tip', 'opinion', 'poll', 'story', 'photo', 'light') }),
  ],
};

/** Short analysis: enums plus one line. No jtbd, no prose; `risks` are bare enum values (normalizeAnalysis reads both shapes). */
const shortAnalysis = obj({
  segment: obj({ who: str, buyingPower: oneOf('budget', 'mid', 'premium', 'mixed', 'unknown'), priceSensitivity: { anyOf: [oneOf('low', 'mid', 'high'), { type: 'null' }] } }),
  motive: oneOf('save_money', 'save_time', 'avoid_mistake', 'status_taste', 'comfort_safety', 'belonging', 'curiosity', 'fix_pain'),
  awareness: oneOf('unaware', 'problem', 'solution', 'product', 'most'),
  hook: obj({ text: str, type: oneOf('choice_ab', 'mistake_n1', 'unpopular_opinion', 'myth_vs_truth', 'number_surprise', 'mini_story', 'how_to_fast', 'before_after', 'question_pain', 'behind_scenes', 'checklist', 'comparison_price') }),
  triggers: { type: 'array', items: oneOf('social_currency', 'trigger', 'emotion', 'public', 'practical', 'story') },
  emotionKind: oneOf('awe', 'humor', 'anger', 'anxiety', 'joy', 'pride', 'curiosity'),
  behaviorFit: obj({ motivation: int, ability: int, prompt: int }),
  cta: obj({ kind: oneOf('reply', 'save', 'send', 'visit', 'dm', 'ask_price', 'none'), text: str }),
  proofKind: oneOf('real_photo', 'catalog_price', 'customer_question', 'how_to_step', 'own_experience', 'none'),
  whyItWorks: str,
  risks: { type: 'array', items: oneOf('claims_unverified', 'price_unknown', 'competitor_mention', 'regulated', 'repeats_recent', 'needs_real_photo', 'low_fit_with_brand_voice') },
  trendRefs: { type: 'array', items: str },
  topicClass: str,
});

const strategistIdea = obj({
  brand: str, title: str, hook: str, audience: str, emotion: str, proof: str, category: str,
  buyerStage: oneOf('awareness', 'consideration', 'decision'), cta: str, plannedOffsetDays: int,
  mix: oneOf('pattern', 'base', 'experiment'),
  targets: { type: 'array', items: target },
  analysis: shortAnalysis,
  lineage: oneOf('none', 'leader-rework', 'leader-similar'), leaderRef: str,
});
export const strategistJsonSchema = obj({ ideas: { type: 'array', items: strategistIdea } });

/** Copywriter answer: per idea `ref` (the number given in the task) and the full channel drafts. */
export const copywriterJsonSchema = obj({ ideas: { type: 'array', items: obj({ ref: int, channels: { type: 'array', items: channel } }) } });

/** Pair judge answer is a plain JSON array read leniently (see plan-copy-judge.ts), so it needs no schema. */
