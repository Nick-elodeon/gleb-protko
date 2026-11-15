"use client";
// CONTRACT STUB (wave 1). Owner: package 1D replaces the bodies; signatures are fixed (SPEC §2.1).
import type { ReactNode } from "react";

export type NextStepAction = { label: string; href?: string; onClick?: () => void | Promise<void> };
export type NextStepProps = { situation: string; primary?: NextStepAction; others?: NextStepAction[]; why?: string; ai?: boolean };
export function NextStep(p: NextStepProps): ReactNode { return <div className="text-sm">{p.situation}</div>; }

export type EntityHeaderProps = { title: ReactNode; number?: string; status?: ReactNode; meta?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } };
export function EntityHeader(p: EntityHeaderProps): ReactNode { return <h1 className="text-xl font-semibold">{p.title}</h1>; }

export type EntityChipProps = { type: string; id: string; label: string };
export function EntityChip(p: EntityChipProps): ReactNode { return <span>{p.label}</span>; }

export type StepperProps = { steps: { key: string; label: string }[]; current: string; compact?: boolean };
export function Stepper(p: StepperProps): ReactNode { return <span>{p.current}</span>; }
