/** POST JSON and keep the status: the step-up guard needs «403 + stepUp» as an answer, not an exception. */
export type PostResult<T = Record<string, unknown>> = { ok: boolean; status: number; data: T & { error?: string; stepUp?: boolean; message?: string } };
export async function postJson<T = Record<string, unknown>>(url: string, body: unknown): Promise<PostResult<T>> {
  const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as PostResult<T>["data"];
  return { ok: res.ok, status: res.status, data };
}
export const needsStepUp = (r: PostResult) => r.status === 403 && r.data?.stepUp === true;
