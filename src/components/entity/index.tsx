"use client";
// Контракт волны 1 (пакет 1D, SPEC §2.1). Сигнатуры NextStep / EntityHeader / EntityChip / Stepper фиксированы.
export { NextStep, ActionButton, type NextStepAction, type NextStepProps } from "./next-step";
export { EntityHeader, HeaderChip, type EntityHeaderProps } from "./header";
export { EntityChip, entityTypeLabel, entityClientHref, type EntityChipProps } from "./chip";
export { Stepper, stepperText, type StepperProps } from "./stepper";
export { EntityTabs, type EntityTab } from "./tabs";
