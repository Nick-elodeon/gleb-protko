import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { recogniseProjectSpeech, storedProjectSpeech } from "@/lib/video-editor/project-speech";

type Ctx = { params: Promise<{ id: string }> };
// POST only starts the server recognition (it runs in the background of this process); GET reports its state
export const maxDuration = 60;
const Lang = z.enum(["lv", "ru", "en"]);
const Body = z.object({ asset: z.string().uuid(), language: Lang, fresh: z.boolean().optional() }).strict();

/** ?asset=…&lang=…: the stored server words of the project's source video (null = not recognised yet; silent = it has no sound). */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const url = new URL(req.url);
  const asset = z.string().uuid().parse(url.searchParams.get("asset"));
  return json(await storedProjectSpeech(s, uuidParam((await params).id), asset, Lang.parse(url.searchParams.get("lang")), { fresh: url.searchParams.get("fresh") === "1" }));
});

/** Start recognising the source video's speech on our server (whisper.cpp; the sound stays on the server, both brands); poll GET. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const id = uuidParam((await params).id);
  const b = await parseBody(req, Body);
  // fresh: the browser's words failed the loop guard — recognise again with beam search, never the words stored before
  return json(await recogniseProjectSpeech(s, id, b.asset, b.language, { fresh: b.fresh }));
});
