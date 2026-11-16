/** Contracts of the publishing layer (package E): networks, specs, adapters, errors. No I/O here. */
export const NETWORKS = ["instagram", "facebook", "threads"] as const;
export type Network = (typeof NETWORKS)[number];
export type DeliveryFormat = "feed" | "story";
export const NETWORK_LABEL: Record<Network, string> = { instagram: "Instagram", facebook: "Facebook-страница", threads: "Threads" };
export const FORMAT_WORD: Record<DeliveryFormat, string> = { feed: "лента", story: "сторис" };

/** `manual:facebook` = an export package for a person (no account is connected, or the network cannot take this format). */
export const MANUAL_PREFIX = "manual:";
export const manualChannel = (n: Network) => `${MANUAL_PREFIX}${n}`;
export const isManualChannel = (c: string) => c === "manual" || c.startsWith(MANUAL_PREFIX);
export function channelNetwork(c: string): Network | null {
  const n = c.startsWith(MANUAL_PREFIX) ? c.slice(MANUAL_PREFIX.length) : c;
  return (NETWORKS as readonly string[]).includes(n) ? (n as Network) : null;
}
export const isNetwork = (v: unknown): v is Network => typeof v === "string" && (NETWORKS as readonly string[]).includes(v);

export type MediaItem = {
  assetId: string; kind: "image" | "video"; url: string; mime: string; bytes: number;
  width: number | null; height: number | null; durationSec: number | null;
};

export type PublishSpec = {
  network: Network;
  format: DeliveryFormat;
  /** feed post kind of the post: post | carousel | reel | story */
  postFormat: "post" | "carousel" | "reel" | "story";
  caption: string;
  hashtags: string[];
  media: MediaItem[];
  cover: MediaItem | null;
};

/** What an adapter needs to talk to a network. The token is used in memory only. */
export type Auth = { token: string; externalId: string; mode: "instagram" | "facebook" | "threads" };

export type LimitIssue = { code: string; message: string };

/** How a failed call must be treated. `retry_safe` = the network certainly did not publish; `unknown` = it may have. */
export type FailureKind = "retry_safe" | "fatal" | "unknown";
export class PublishFailure extends Error {
  constructor(message: string, public kind: FailureKind, public code: string) {
    super(message);
    this.name = "PublishFailure";
  }
}

/** Raised by the Meta HTTP layer: the network answered with an error body. */
export class MetaApiError extends Error {
  constructor(message: string, public status: number, public code?: number, public subcode?: number, public transient = false) {
    super(message);
    this.name = "MetaApiError";
  }
}
/** The request did not complete (timeout, reset, unreadable body): the outcome of a write is unknown. */
export class MetaNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetaNetworkError";
  }
}

export type PublishHooks = {
  /** Remote ids already published by an earlier attempt (resume). */
  done: string[];
  /** Call right BEFORE the irreversible request of each unit (persists status `submitting`; throws if the delivery was cancelled). */
  beforeSubmit(): Promise<void>;
  /** Call right AFTER a unit was published (persists the remote id). */
  onPublished(remoteId: string): Promise<void>;
};
export type PublishResult = { remoteIds: string[]; permalink: string | null };
export type RecentItem = { id: string; permalink: string | null; createdAt: string | null; text: string };
export type HealthResult = { ok: boolean; username?: string | null; code?: string; message?: string };

export interface PublishAdapter {
  network: Network;
  /** Can this adapter publish the format at all (otherwise the delivery becomes a manual package). */
  supports(format: DeliveryFormat, postFormat: PublishSpec["postFormat"], media: Pick<MediaItem, "kind">[]): boolean;
  /** Pure checks of sizes, counts and caption length. */
  check(spec: PublishSpec): LimitIssue[];
  publish(auth: Auth, spec: PublishSpec, hooks: PublishHooks): Promise<PublishResult>;
  health(auth: Auth): Promise<HealthResult>;
  /** Long-lived token refresh; null = this kind of token does not refresh. */
  refresh?(auth: Auth): Promise<{ token: string; expiresAt: Date | null } | null>;
  /** Best-effort revoke at the network. */
  revoke?(auth: Auth): Promise<void>;
  /** Last published items: the person picks the right one when reconciling an `unknown` delivery. */
  recent(auth: Auth, limit?: number): Promise<RecentItem[]>;
  /** Used quota of the rolling 24 h window, if the network tells. */
  quota?(auth: Auth): Promise<{ used: number; total: number } | null>;
}

/** Delivery statuses that mean «something is happening at the network right now». */
export const IN_FLIGHT = ["preparing", "media_ready", "submitting"] as const;
/** Statuses after which nothing happens without a person. */
export const FINAL = ["published", "failed", "unknown", "cancelled"] as const;
