import { getObject } from "@/lib/storage";
import { isPublicMediaKey } from "@/lib/files/keys";

/**
 * Serves public content media for the local storage driver (dev / single-server installs): only `img|vid|aud|out/…`.
 * Keys are random UUIDs, so URLs are unguessable — Instagram must be able to fetch them without auth to publish.
 * Private attachments (`att/…`) are never served here (404): they go through /api/attachments/[id] with a session.
 */
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime", ogg: "audio/ogg", mp3: "audio/mpeg", webm: "video/webm", svg: "image/svg+xml" };
/** SVG logos are checked on upload (src/lib/svg-logo.ts); opened directly they still may not run anything. */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key } = await params;
  const k = key.join("/");
  if (!isPublicMediaKey(k)) return new Response("Not found", { status: 404 });
  try {
    const buf = await getObject(k);
    const ext = k.split(".").pop() ?? "";
    return new Response(new Uint8Array(buf), {
      headers: { "content-type": TYPES[ext] ?? "application/octet-stream", "cache-control": "public, max-age=31536000, immutable", "content-length": String(buf.length), "x-content-type-options": "nosniff", ...(ext === "svg" ? { "content-security-policy": SVG_CSP } : {}) },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
