import { publicPost } from "@/lib/links";
import { demoAllowed, DemoForm } from "../_demo";

/** POST /p/send — demo of a public POST without a link (rate limit, honeypot, zod, `link.submitted`). */
const post = publicPost({
  purpose: null, action: "demo", schema: DemoForm,
  handle: async () => ({ entity: { type: "demo", id: "public" } }),
});

export async function POST(req: Request) {
  if (!demoAllowed()) return new Response("Not found", { status: 404 });
  const b = new URL(req.url).searchParams.get("b") === "homestory" ? "homestory" : "polar";
  const res = await post(req);
  if (res.status === 303) return new Response(null, { status: 303, headers: { ...Object.fromEntries(res.headers), Location: `/p?b=${b}&sent=1` } });
  return res;
}
