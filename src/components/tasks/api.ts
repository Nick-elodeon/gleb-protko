"use client";
/** Client calls of the task API that keep the error body (`checklistItemId`, `reason`) for «переход к пункту». */
import { api, ApiError } from "@/lib/api-client";
import { t } from "@/i18n";

export class TaskApiError extends Error {
  constructor(message: string, readonly status: number, readonly data: Record<string, unknown>) { super(message); }
}

export async function taskApi<T = unknown>(url: string, method = "POST", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, credentials: "same-origin", headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    // Reuse the standard offline text.
    return api<T>(url, { method, body });
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* not json */ }
  if (!res.ok) {
    if (res.status === 409 || res.status === 400 || res.status === 422 || res.status === 403) throw new TaskApiError(String(data.error ?? t("common.common.neUdalosSohranit")), res.status, data);
    throw new ApiError(String(data.error ?? t("tasks.api.sboyNaServereKod", { status: res.status })), res.status, res.status >= 500 ? "server" : "unknown");
  }
  return data as T;
}
