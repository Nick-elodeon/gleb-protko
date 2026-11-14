import { getObject } from "@/lib/storage";

/**
 * Serves files for the local storage driver (dev / single-server installs).
 * Keys are random UUIDs, so URLs are unguessable — Instagram must be able to
 * fetch them without auth to publish.
 */
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", mp4: "video/mp4", mov: "video/quicktime", ogg: "audio/ogg", mp3: "audio/mpeg", webm: "video/webm" };

export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key } = await params;
  const k = key.join("/");
  if (!/^[a-z]+\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.[a-z0-9]+$/.test(k)) return new Response("Not found", { status: 404 });
  try {
    const buf = await getObject(k);
    const ext = k.split(".").pop() ?? "";
    return new Response(new Uint8Array(buf), {
      headers: { "content-type": TYPES[ext] ?? "application/octet-stream", "cache-control": "public, max-age=31536000, immutable", "content-length": String(buf.length) },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
