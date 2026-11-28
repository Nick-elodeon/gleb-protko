import { getSession } from "@/lib/auth";
import { servePoolFile } from "@/lib/pool/serve";

type P = { params: Promise<{ id: string; variant: string }> };

/** Raw pool material (M0-1): `thumb` | `preview` | `original`, session + can(pool.read); see src/lib/pool/serve.ts. */
export async function GET(req: Request, { params }: P) {
  const { id, variant } = await params;
  return servePoolFile(await getSession(), id, variant, req);
}
