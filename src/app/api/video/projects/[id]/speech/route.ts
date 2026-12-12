import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { HttpError } from "@/lib/auth";
import { recogniseProjectSpeech, storedProjectSpeech } from "@/lib/video-editor/project-speech";
import { activeSpeechJob, parseSpeechForm, speechJobState, startSpeechJob } from "@/lib/video-editor/speech-engines";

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
  // ?job=…: the state of a recognition by quality (multipart POST below) with its log
  const job = url.searchParams.get("job");
  if (job) return json(speechJobState(s, uuidParam((await params).id), z.string().uuid().parse(job)));
  // ?active=1: a recognition of this project still running on the server (the editor opened later shows it and picks up the result)
  if (url.searchParams.get("active")) return json({ job: activeSpeechJob(s, uuidParam((await params).id)) });
  const asset = z.string().uuid().parse(url.searchParams.get("asset"));
  return json(await storedProjectSpeech(s, uuidParam((await params).id), asset, Lang.parse(url.searchParams.get("lang")), { fresh: url.searchParams.get("fresh") === "1" }));
});

/** Start recognising the source video's speech on our server (whisper.cpp; the sound stays on the server, both brands); poll GET. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const id = uuidParam((await params).id);
  // multipart (08.12): the clip's SOUND (16 kHz mono WAV, ≤ VIDEO_LIMITS.maxServerSpeechSeconds — never the video) → recognition by quality (cloud with word times
  // where the brand allows it, whisper.cpp beam 5 on our server), each result guarded and checked for coverage; poll GET ?job=
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    // `language` = the language SPOKEN in the video (recognition runs in it); optional `captionLanguage` = the captions' language (another
    // one: the server translates right after the recognition, same job); `fresh` = «Повторить» (the old words are not kept)
    const f = parseSpeechForm(await req.formData());
    if (f.audio.size > 44 + VIDEO_LIMITS.maxServerSpeechSeconds * 16_000 * 2) throw new HttpError(413, "AUDIO_TOO_LARGE");
    return json(await startSpeechJob(s, id, Buffer.from(await f.audio.arrayBuffer()), f.language, { captionLanguage: f.captionLanguage, fresh: f.fresh, consent: f.consent }));
  }
  const b = await parseBody(req, Body);
  // fresh: the browser's words failed the loop guard — recognise again with beam search, never the words stored before
  return json(await recogniseProjectSpeech(s, id, b.asset, b.language, { fresh: b.fresh }));
});
