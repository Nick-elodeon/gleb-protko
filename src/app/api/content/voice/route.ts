import { HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { transcribe } from "@/lib/stt";
import { integrationStatus } from "@/lib/env";

/** Voice note → text for the request field (row 3). Only when speech recognition is connected; otherwise the form has no microphone. */
export const POST = route(async (req: Request) => {
  const form = await req.formData();
  await guard(BusinessId.parse(form.get("business") ?? "polar"));
  if (!integrationStatus().stt) throw new HttpError(409, "Распознавание речи не подключено — введите запрос текстом.");
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new HttpError(400, "Нет записи.");
  if (f.size > 10_000_000) throw new HttpError(413, "Запись длиннее 10 МБ — продиктуйте короче.");
  const text = await transcribe(Buffer.from(await f.arrayBuffer()), f.name || "voice.webm", f.type || "audio/webm");
  if (!text) throw new HttpError(422, "Речь не распозналась. Попробуйте ещё раз или введите текстом.");
  return json({ text });
});
