/** Hosts a stored or shown post link may point to. Anything else is dropped (phishing from the interface). */
const HOSTS = new Set([
  'instagram.com', 'www.instagram.com', 'facebook.com', 'www.facebook.com', 'm.facebook.com',
  'threads.net', 'www.threads.net', 'threads.com', 'www.threads.com',
]);

/** The link as it is safe to store and show, or null: https, no credentials or port, a known host, at most 500 characters. */
export function safePermalink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !HOSTS.has(url.hostname)) return null;
    return url.toString();
  } catch { return null; }
}
