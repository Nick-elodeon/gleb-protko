export const dynamic = "force-dynamic";

/** The build this server runs (the same id is inlined into the browser bundle): an open tab compares it and offers a refresh. */
export async function GET(): Promise<Response> {
  return Response.json({ build: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev" }, { headers: { "Cache-Control": "no-store" } });
}
