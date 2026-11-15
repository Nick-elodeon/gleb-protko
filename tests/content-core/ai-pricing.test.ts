import { describe, expect, it } from 'vitest';
import { AI_ESTIMATE_MICROS, IMAGE_FALLBACK_MICROS, usageCostMicros } from '@/lib/content-core/ai-pricing';

describe('AI pricing math (USD micros, rounded up)', () => {
  it('prices Sonnet 5.5 at $2 in / $10 out per MTok', () => {
    expect(usageCostMicros('anthropic', 'claude-sonnet-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12_000_000);
    expect(usageCostMicros('anthropic', 'claude-sonnet-5-5', { inputTokens: 10_000, outputTokens: 2_000 })).toBe(40_000);
  });
  it('prices Haiku and Opus from the verified inbox table', () => {
    expect(usageCostMicros('anthropic', 'claude-haiku-5-5', { inputTokens: 50_000, outputTokens: 50_000 })).toBe(30_000);
    // Over 100K prompt tokens Haiku 5.5 pays the long-context tier for the whole request.
    expect(usageCostMicros('anthropic', 'claude-haiku-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(3_000_000);
    expect(usageCostMicros('anthropic', 'claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(24_000_000);
  });
  it('never treats an unknown Claude model as free: it is priced as Opus', () => {
    expect(usageCostMicros('anthropic', 'claude-unknown-9', { inputTokens: 1_000_000, outputTokens: 0 })).toBe(4_000_000);
  });
  it('counts cache reads and writes', () => {
    expect(usageCostMicros('anthropic', 'claude-sonnet-5-5', { cachedInputTokens: 1_000_000 })).toBe(100_000);
    expect(usageCostMicros('anthropic', 'claude-sonnet-5-5', { cacheCreationInputTokens: 1_000_000 })).toBe(4_000_000);
  });
  it('prices the Gemini image model: $0.25 in, $30 per MTok of image output (~$0.0336 for 1120 tokens)', () => {
    expect(usageCostMicros('gemini', 'gemini-3.1-flash-lite-image', { inputTokens: 1_000_000 })).toBe(250_000);
    expect(usageCostMicros('gemini', 'gemini-3.1-flash-lite-image', { imageOutputTokens: 1120, textOutputTokens: 0 })).toBe(33_600);
    expect(usageCostMicros('gemini', 'gemini-3.1-flash-lite-image', { imageOutputTokens: 1000, textOutputTokens: 1000, thoughtsTokens: 1000 })).toBe(30_000 + 1_500 + 1_500);
  });
  it('prices unsplit Gemini output as image output (worst case) and unknown Gemini models at the top rates', () => {
    expect(usageCostMicros('gemini', 'gemini-3.1-flash-lite-image', { outputTokens: 1000 })).toBe(30_000);
    expect(usageCostMicros('gemini', 'gemini-9-future', { inputTokens: 1_000_000 })).toBe(1_500_000);
  });
  it('ignores garbage numbers', () => {
    expect(usageCostMicros('anthropic', 'claude-sonnet-5-5', { inputTokens: -5, outputTokens: Number.NaN })).toBe(0);
    expect(usageCostMicros('gemini', 'gemini-3.8-flash', undefined)).toBe(0);
  });
  it('keeps sane estimates: a carousel is estimated above its worst provider cost and an image above the fallback', () => {
    expect(AI_ESTIMATE_MICROS.carousel).toBeGreaterThan(usageCostMicros('anthropic', 'claude-sonnet-5-5', { inputTokens: 30_000, outputTokens: 16_000 }) + 4 * IMAGE_FALLBACK_MICROS);
    expect(AI_ESTIMATE_MICROS.image).toBeGreaterThanOrEqual(IMAGE_FALLBACK_MICROS);
  });
});
