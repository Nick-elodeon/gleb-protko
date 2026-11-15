"use client";
// CONTRACT STUB (wave 1). Owner: package 1B replaces the bodies; signatures are fixed (docs/council/ROADMAP.md, «Контракты»).
import type { ReactNode } from "react";

export type EntityType = "task" | "order" | "deal" | "contact" | "booking" | "conversation" | "post" | "campaign" | "lab_item" | "payment" | "quote" | "user";

export type EntityActivityProps = { type: EntityType; id: string; compact?: boolean; defaultFilter?: "all" | "comments" | "changes" | "files" | "client" };
export function EntityActivity(_p: EntityActivityProps): ReactNode { return <div className="text-sm text-muted">Активность загружается…</div>; }

export type EntityFilesProps = { type: EntityType; id: string; tags?: string[]; preset?: string; checklistItemId?: string };
export function EntityFiles(_p: EntityFilesProps): ReactNode { return <div className="text-sm text-muted">Файлы загружаются…</div>; }

export type ComposerProps = { type: EntityType; id: string; placeholder?: string };
export function Composer(_p: ComposerProps): ReactNode { return null; }
