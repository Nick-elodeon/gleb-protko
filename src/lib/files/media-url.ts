/**
 * Browser URL of a stored file (client-safe: no node imports). Public content media → `/api/files/<key>`; raw pool
 * materials (`pool/…`) → the protected `/api/pool/<asset or material id>/<variant>` (session + can(pool.read)).
 */
export type MediaVariant = "thumb" | "preview" | "original";

export function mediaUrl(m: { id: string; key: string }, variant: MediaVariant = "preview"): string {
  return m.key.startsWith("pool/") ? `/api/pool/${m.id}/${variant}` : `/api/files/${m.key}`;
}
