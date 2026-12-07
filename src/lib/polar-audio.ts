/**
 * The owner's rule for a Polar voice (07.12, flag only): the speech AUDIO of Polar reaches any cloud speech model — Gemini, OpenAI,
 * ElevenLabs Scribe — only with the server switch MONTAGE_CLOUD_ASR_POLAR=1. No consent tick, no browser field opens it. HomeStory and
 * audio of no business are unchanged. Dependency-free: imported by the gateway-side montage code and by `stt.ts` alike.
 */
export type AudioBusiness = "polar" | "homestory" | null | undefined;

export const polarCloudAsrAllowed = (env: NodeJS.ProcessEnv = process.env) => env.MONTAGE_CLOUD_ASR_POLAR === "1";
export const cloudAudioAllowedFor = (business: AudioBusiness, env: NodeJS.ProcessEnv = process.env) => business !== "polar" || polarCloudAsrAllowed(env);
