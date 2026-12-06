// Cache contract of the pinned @remotion/whisper-webgpu 4.0.541 base model.
const basePath = 'https://remotion.media/models/whisper-base_timestamped-v1/';
const recoverableFiles = new Set(['onnx/encoder_model.onnx', 'onnx/decoder_model_merged_q4.onnx']);
const maxBytes = 128 * 1024 * 1024;

export async function prepareWhisperModel(
  download: (onProgress: (value: { file: string | null; progress: number }) => void) => Promise<unknown>,
  model: string,
  onProgress: (progress: number) => void,
  signal?: AbortSignal,
) {
  const attempted = new Set<string>();
  let progress = 0;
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
      if (model !== 'base' || !file || !recoverableFiles.has(file) || attempted.has(file) ||
        typeof caches === 'undefined' || !(error instanceof Error) ||
        error.name !== 'NetworkError' || !/Cache\.put/i.test(error.message)) throw error;
      attempted.add(file);
      const { env } = await import('@huggingface/transformers');
      if (!env.useBrowserCache || env.useCustomCache) throw error;
      await seedModelFile(await caches.open(env.cacheKey), basePath + file, signal);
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
  await cache.put(url, new Response(new Blob(parts), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes) } }));
  signal?.throwIfAborted();
}
