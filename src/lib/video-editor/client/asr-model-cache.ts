// Cache contract of the pinned @remotion/whisper-webgpu 4.0.541 base model.
const basePath = 'https://remotion.media/models/whisper-base_timestamped-v1/';
const recoverableFiles = new Set(['onnx/encoder_model.onnx', 'onnx/decoder_model_merged_q4.onnx']);
const maxBytes = 128 * 1024 * 1024;

/** The browser refused to save a model file (quota, blocked storage, OPFS / Cache API failure). */
class StorageWriteError extends Error {
  constructor(cause: unknown) { super('Model file could not be saved', { cause }); this.name = 'StorageWriteError'; }
}

const STORAGE_NAMES = new Set(['QuotaExceededError', 'SecurityError', 'InvalidStateError', 'NotAllowedError', 'UnknownError', 'StorageWriteError']);
/**
 * True when the failure is about SAVING the model (browser storage), not about getting it. Anything that looks like a failed
 * download (HTTP status, offline) is false: that one is shown to the person, because no storage trick can fix it.
 */
export function isStorageFailure(error: unknown): boolean {
  // a DOMException from another realm (jsdom, an iframe) is not `instanceof Error`; name and message are all that is read
  if (!error || typeof error !== 'object' || typeof (error as Error).name !== 'string') return false;
  const message = String((error as Error).message ?? '');
  error = error as Error;
  if (/Could not download|HTTP \d{3}|Failed to fetch|Load failed|Unexpected Whisper weight|Incomplete Whisper|exceeded its declared/i.test(message) && !/Cache\.put/i.test(message)) return false;
  if (STORAGE_NAMES.has((error as Error).name)) return true;
  if ((error as Error).name === 'NetworkError' && /Cache\.(put|add)|cache/i.test(message)) return true;
  return /quota|storage|opfs|indexeddb|Cache\.(put|add)|model cache is required|not fully cached|caches is (not defined|undefined)/i.test(message);
}

// ---- In-memory fallback ------------------------------------------------------------------------------------------------
// When the browser will not keep the model, the vendor downloader is pointed at a cache that lives in memory for this one
// recognition run (Transformers.js custom cache). The model works the same; it is just downloaded again next time.
type CacheLike = { match: (request: string | { url: string }) => Promise<Response | undefined>; put: (request: string | { url: string }, response: Response) => Promise<void> };
const keyOf = (request: string | { url: string }) => typeof request === 'string' ? request : request.url;
let memoryFiles: Map<string, Blob> | null = null;
let restoreEnv: (() => void) | null = null;

function createMemoryCache(files: Map<string, Blob>, persistent: () => Promise<Cache | null>): CacheLike {
  return {
    async match(request) {
      const blob = files.get(keyOf(request));
      if (blob) return new Response(blob, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(blob.size) } });
      try { return await (await persistent())?.match(keyOf(request)); } catch { return undefined; }
    },
    async put(request, response) {
      const blob = await response.blob();
      files.set(keyOf(request), blob);
    },
  };
}

/** Routes model downloads of this run into memory. Idempotent. Returns false when the Transformers.js environment cannot take a custom cache. */
export async function useMemoryModelCache(): Promise<boolean> {
  if (restoreEnv) return true;
  const { env } = await import('@huggingface/transformers') as unknown as { env: { useCustomCache?: boolean; customCache?: unknown; useBrowserCache?: boolean; cacheKey?: string } };
  if (!env || typeof env !== 'object') return false;
  const files = new Map<string, Blob>();
  const key = env.cacheKey;
  const persistent = async () => typeof caches !== 'undefined' && key ? caches.open(key) : null;
  const previous = { useCustomCache: env.useCustomCache, customCache: env.customCache };
  env.customCache = createMemoryCache(files, persistent);
  env.useCustomCache = true;
  memoryFiles = files;
  restoreEnv = () => { env.useCustomCache = previous.useCustomCache; env.customCache = previous.customCache; };
  return true;
}

/** Frees the in-memory model and puts the environment back. Safe to call any time (also when nothing was switched on). */
export function releaseMemoryModelCache() {
  restoreEnv?.();
  restoreEnv = null;
  memoryFiles?.clear();
  memoryFiles = null;
}
export const memoryModelCacheActive = () => restoreEnv !== null;

export async function prepareWhisperModel(
  download: (onProgress: (value: { file: string | null; progress: number }) => void) => Promise<unknown>,
  model: string,
  onProgress: (progress: number) => void,
  signal?: AbortSignal,
) {
  const attempted = new Set<string>();
  let progress = 0;
  let inMemory = memoryModelCacheActive();
  for (;;) {
    signal?.throwIfAborted();
    let file: string | null = null;
    try {
      await download(value => {
        file = value.file;
        progress = Math.max(progress, value.progress);
        onProgress(progress);
      });
      return;
    } catch (error) {
      signal?.throwIfAborted();
      let failure: unknown = error;
      const seedable = !inMemory && model === 'base' && file && recoverableFiles.has(file) && !attempted.has(file) &&
        typeof caches !== 'undefined' && error instanceof Error && error.name === 'NetworkError' && /Cache\.put/i.test(error.message);
      if (seedable) {
        attempted.add(file!);
        const { env } = await import('@huggingface/transformers');
        if (env.useBrowserCache && !env.useCustomCache) {
          try {
            await seedModelFile(await caches.open(env.cacheKey), basePath + file, signal);
            continue;
          } catch (seedError) {
            signal?.throwIfAborted();
            // a seed that failed on the network or on the size check is a download problem; one that failed on the save falls through to memory
            if (!(seedError instanceof StorageWriteError)) throw seedError;
            failure = seedError;
          }
        }
      }
      if (inMemory || !isStorageFailure(failure)) throw error;
      if (!(await useMemoryModelCache())) throw error;
      inMemory = true;
    }
  }
}

async function seedModelFile(cache: Cache, url: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const existing = await cache.match(url);
  if (existing) {
    await existing.body?.cancel().catch(() => undefined);
    return;
  }
  signal?.throwIfAborted();
  const response = await fetch(url, { signal, cache: 'no-store', redirect: 'error' });
  const rawLength = response.headers.get('content-length');
  const expected = Number(rawLength);
  if (response.status !== 200 || !response.body || !Number.isSafeInteger(expected) || expected <= 0 || expected > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Unexpected Whisper weight response or size');
  }
  const reader = response.body.getReader();
  const parts: ArrayBuffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > expected) throw new Error('Whisper weight response exceeded its declared size');
      parts.push(Uint8Array.from(value).buffer);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  if (bytes !== expected) throw new Error('Incomplete Whisper weight response');
  try { await cache.put(url, new Response(new Blob(parts), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes) } })); }
  catch (error) { throw new StorageWriteError(error); }
  signal?.throwIfAborted();
}
