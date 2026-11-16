import { z } from 'zod';
import { StyleTweakSchema } from './style-tweak-schema';
import { ICON_NAMES } from './icons';
import type { MontageProject, Overlay, OverlayKind } from './types';
import { MAX_ZOOM } from './zoom';

/** Where each template sits by default (normalised). The planner may override x/y. */
export const DEFAULT_POS: Record<OverlayKind, { x: number; y: number }> = {
  hook: { x: 0.08, y: 0.1 },
  price: { x: 0.5, y: 0.2 },
  stat: { x: 0.5, y: 0.3 },
  endcard: { x: 0.5, y: 0.7 },
  scene: { x: 0.5, y: 0.5 },
  iconlabel: { x: 0.5, y: 0.4 },
  list: { x: 0.5, y: 0.38 },
};

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/u);
const icon = z.enum(ICON_NAMES as [string, ...string[]]);

/**
 * Contract between the montage planner (a language model reading the verified transcript, or a person)
 * and the engine. The engine only draws what validates here; it never trusts free text from the planner for layout.
 */
export const PlanSchema = z.object({
  overlays: z.array(z.object({
    kind: z.enum(['hook', 'price', 'stat', 'endcard', 'scene', 'iconlabel', 'list']),
    start: z.number().min(0), end: z.number().positive(),
    text: z.string().min(1).max(160),
    tag: z.string().max(60).optional(), sub: z.string().max(90).optional(), chip: z.string().max(40).optional(),
    icon: icon.optional(), diagram: z.enum(['grow', 'none']).optional(),
    accent: hex.optional(), scale: z.number().min(0.5).max(2).optional(),
    x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional(),
    why: z.string().max(200).optional(),
  })).max(40),
  zooms: z.array(z.object({ start: z.number().min(0), end: z.number().positive(), scale: z.number().min(1).max(MAX_ZOOM) })).max(40).default([]),
  captionOff: z.array(z.object({ start: z.number().min(0), end: z.number().positive() })).max(20).default([]),
  style: StyleTweakSchema.optional(),
});
export type MontagePlan = z.infer<typeof PlanSchema>;

export function parsePlan(json: unknown, duration: number): { ok: true; plan: MontagePlan } | { ok: false; errors: string[] } {
  const r = PlanSchema.safeParse(json);
  if (!r.success) return { ok: false, errors: r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) };
  const errors: string[] = [];
  const check = (label: string, a: { start: number; end: number }) => { if (a.end <= a.start) errors.push(`${label}: end must be after start`); if (a.end > duration + 0.05) errors.push(`${label}: ends after the video (${a.end} > ${duration.toFixed(2)})`); };
  r.data.overlays.forEach((o, i) => check(`overlays.${i}`, o));
  r.data.zooms.forEach((o, i) => check(`zooms.${i}`, o));
  r.data.captionOff.forEach((o, i) => check(`captionOff.${i}`, o));
  return errors.length ? { ok: false, errors } : { ok: true, plan: r.data };
}

export function applyPlan(project: MontageProject, plan: MontagePlan): MontageProject {
  const overlays: Overlay[] = plan.overlays.map((o, i) => ({
    id: `o${i}`, kind: o.kind, start: o.start, end: o.end,
    x: o.x ?? DEFAULT_POS[o.kind].x, y: o.y ?? DEFAULT_POS[o.kind].y,
    text: o.text, tag: o.tag, sub: o.sub, chip: o.chip, icon: o.icon, diagram: o.diagram, accent: o.accent, scale: o.scale,
    source: { rule: 'planner' },
  })).sort((a, b) => a.start - b.start).map((o, i) => ({ ...o, id: `o${i}` }));
  return { ...project, overlays, zooms: plan.zooms, captionOff: plan.captionOff };
}
