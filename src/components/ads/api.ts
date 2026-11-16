"use client";
/** Мини-обёртка fetch для форм рекламы/SEO: возвращает читаемый текст ошибки, а не исключение. */
export async function send<T = Record<string, unknown>>(url: string, body: BodyInit | object, method = "POST"): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const res = await fetch(url, { method, headers: isForm ? undefined : { "content-type": "application/json" }, body: isForm ? (body as FormData) : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: typeof data?.error === "string" ? data.error : "Не получилось. Попробуйте ещё раз." };
    return { ok: true, data: data as T };
  } catch { return { ok: false, error: "Нет связи с сервером. Проверьте интернет и повторите." }; }
}
