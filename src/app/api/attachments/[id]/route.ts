import { getSession } from "@/lib/auth";
import { serveAttachment } from "@/lib/files/attachments";

/** Private attachment: session + can("attachment.read"); `?download=1` forces a download. Wave 1B adds PATCH/DELETE. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serveAttachment(await getSession(), id, { download: new URL(req.url).searchParams.get("download") === "1" });
}
