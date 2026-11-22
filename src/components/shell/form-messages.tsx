"use client";
import { useEffect } from "react";
import { t } from "@/i18n";

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** Текст вместо стандартного сообщения браузера («Please fill out this field.») на языке панели. Пусто — оставить своё. */
export function validationText(el: Field): string {
  const v = el.validity;
  if (v.customError) return "";
  if (v.valueMissing) return el instanceof HTMLSelectElement ? t("shell.formMessages.select") : el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? t("shell.formMessages.check") : t("shell.formMessages.required");
  if (v.typeMismatch) return el instanceof HTMLInputElement && el.type === "email" ? t("shell.formMessages.email") : el instanceof HTMLInputElement && el.type === "url" ? t("shell.formMessages.url") : t("shell.formMessages.format");
  if (v.patternMismatch) return el.title || t("shell.formMessages.format");
  if (v.tooShort) return t("shell.formMessages.tooShort", { min: (el as HTMLInputElement).minLength });
  if (v.tooLong) return t("shell.formMessages.tooLong", { max: (el as HTMLInputElement).maxLength });
  if (v.rangeUnderflow) return t("shell.formMessages.min", { min: (el as HTMLInputElement).min });
  if (v.rangeOverflow) return t("shell.formMessages.max", { max: (el as HTMLInputElement).max });
  if (v.badInput || v.stepMismatch) return t("shell.formMessages.number");
  return "";
}

/**
 * Один раз на всё приложение: стандартные подсказки браузера в формах (английские при английском браузере) заменяются
 * текстом панели. Слушаем `invalid` на этапе перехвата и сбрасываем текст при следующем вводе.
 */
export function FormMessages() {
  useEffect(() => {
    const onInvalid = (e: Event) => {
      const el = e.target as Field;
      if (!el || typeof el.setCustomValidity !== "function") return;
      el.setCustomValidity("");
      const msg = validationText(el);
      if (msg) el.setCustomValidity(msg);
    };
    const clear = (e: Event) => { const el = e.target as Field; if (el && typeof el.setCustomValidity === "function") el.setCustomValidity(""); };
    document.addEventListener("invalid", onInvalid, true);
    document.addEventListener("input", clear, true);
    document.addEventListener("change", clear, true);
    return () => { document.removeEventListener("invalid", onInvalid, true); document.removeEventListener("input", clear, true); document.removeEventListener("change", clear, true); };
  }, []);
  return null;
}
