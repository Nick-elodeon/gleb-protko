import { z } from 'zod';
import { GROUP_PRESETS } from './grouping';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/u);
/** What a brief may change about the brand-derived style. Anything not listed here cannot be changed from text. */
export const StyleTweakSchema = z.object({
  accent: hex.optional(),
  look: z.enum(['word', 'phrase', 'karaoke', 'block']).optional(),
  group: z.enum(Object.keys(GROUP_PRESETS) as [string, ...string[]]).optional(),
  emphasisTerms: z.array(z.string().min(2).max(40)).max(10).optional(),
});
export type StyleTweak = z.infer<typeof StyleTweakSchema>;
