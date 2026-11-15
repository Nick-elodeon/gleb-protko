import { z } from "zod";
import { publicPost, formBool } from "@/lib/links";
import { submitViaLink } from "@/lib/feedback/service";

/**
 * POST /f/<token>/send — the client's rating (+ comment, consent to publish). One row per link: sending again updates it.
 * Plain `<form method="post">` → 303 back with `?sent=send`; fetch with JSON gets `{ ok: true }`.
 */
const post = publicPost({
  purpose: "feedback", action: "send",
  schema: z.object({
    rating: z.coerce.number().int().min(1).max(5),
    text: z.string().max(2000).default(""),
    publicOk: formBool,
  }),
  handle: async (tx, { link, data, actor }) => {
    await submitViaLink(tx, link!, data, actor);
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
