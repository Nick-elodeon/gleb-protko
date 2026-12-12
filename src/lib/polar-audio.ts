/**
 * The owner's rule for a Polar voice: 07.12 — cloud speech models only with a server switch; 12.12 the owner changed it («разрешить для
 * Полар облачное распознавание, как у HomeStory… если гемини лучше то надо через него»): the speech AUDIO of Polar now goes to the cloud
 * speech models like HomeStory's by default. The server switch MONTAGE_CLOUD_ASR_POLAR=0 turns it off again. No consent tick, no browser
 * field changes it. HomeStory and audio of no business are unchanged. Dependency-free: imported by the gateway-side montage code and by `stt.ts` alike.
 */
export type AudioBusiness = "polar" | "homestory" | null | undefined;

export const polarCloudAsrAllowed = (env: NodeJS.ProcessEnv = process.env) => env.MONTAGE_CLOUD_ASR_POLAR !== "0";
export const cloudAudioAllowedFor = (business: AudioBusiness, env: NodeJS.ProcessEnv = process.env) => business !== "polar" || polarCloudAsrAllowed(env);

/**
 * The sound of a pool MATERIAL may go to a cloud speech model (OpenAI / ElevenLabs on ingest): HomeStory yes; Polar only with the switch;
 * a material whose business is not known yet — the bot ingests a batch BEFORE the person taps [Polar]/[HomeStory]/[Общее] — or «Общее»
 * (null) never: it may be a Polar client. The transcription is queued when the business is set (`queueMaterialTranscription`).
 */
export const materialAudioMayGoToCloud = (business: AudioBusiness, env: NodeJS.ProcessEnv = process.env) => business === "homestory" || (business === "polar" && polarCloudAsrAllowed(env));
