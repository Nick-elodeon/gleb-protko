import { publicPost } from "@/lib/links";
import { demoAllowed, DemoForm } from "../../_demo";

/** POST /p/<token>/send — demo of a public POST with a link (any purpose). */
const post = publicPost({
  purpose: ["quote", "order", "measure", "feedback", "waiver", "book"], action: "send", schema: DemoForm,
  handle: async () => undefined,
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  if (!demoAllowed()) return new Response("Not found", { status: 404 });
  return post(req, ctx);
}
