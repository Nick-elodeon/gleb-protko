/** CAL: the shared shapes of the calendar page and its API (pure types, no I/O). */
import type { StatusKey, SubKey } from './status';

export type CalendarNetwork = 'instagram' | 'facebook' | 'threads';
export type CalendarKind = 'idea' | 'material' | 'scheduled' | 'published' | 'failed' | 'threads';
export type CalendarState =
  | 'idea' | 'draft' | 'generating' | 'review' | 'approved' | 'scheduled' | 'publishing'
  | 'published' | 'partial' | 'failed' | 'uncertain' | 'planned';
export type CalendarFormat = 'carousel' | 'story' | 'photo' | 'post' | 'reel' | 'threads';
/** A panel idea or post asks for attention before it goes on: a Reels that is only trimmed footage, a carousel with an open stop-check. */
export type CalendarFlag = 'needs_montage' | 'needs_fix';
export type CalendarMove = 'idea' | 'publication' | 'reel' | null;

export type CalendarAccount = { id: string; provider: string; format: 'feed' | 'story'; state: string; reason?: string };

export type CalendarEntry = {
  /** 'idea:<id>' | 'content:<id>' | 'reel:<assetId>' | 'threads:<id>' */
  key: string;
  kind: CalendarKind;
  state: CalendarState;
  /** CAL-2: one of the eight statuses, set by the server from `state`. */
  status: StatusKey;
  /** The second line under the status: publishing now, not confirmed by the network, published not everywhere. */
  sub?: SubKey;
  /** Brand slug. */
  brand: string;
  /** ISO moment; the day is cut by the client in the display zone. */
  at: string;
  /** Show the time of day (deliveries, Reels, Threads). */
  timed: boolean;
  /** At most 90 characters, cut on the server. */
  title: string;
  format: CalendarFormat;
  networks: CalendarNetwork[];
  ideaId?: string; contentId?: string; assetId?: string;
  /** A material made from a plan idea. */
  fromIdea?: true;
  /** Reels idea: montage genre from the idea's hook type. */
  genre?: string;
  /** A Threads plan row: the week it belongs to (Monday, YYYY-MM-DD). */
  threads?: { week: string };
  /** '/api/media/<id>' */
  cover?: string;
  accounts?: CalendarAccount[];
  /** Our own reason code, never provider text. */
  reason?: string;
  /** Only an https link on an Instagram, Facebook or Threads host. */
  permalink?: string;
  move: CalendarMove;
  /** Panel: the post stands in the schedule (approved / scheduled): moving it takes it off the schedule and puts it back (needs the approver). */
  live?: true;
  /** Panel: what the post still needs (the plan card says it in words). */
  flag?: CalendarFlag;
  /** Panel: idea-engine analysis and the three scores of a plan idea (the chip shows the bars). */
  ie?: import('@/lib/content/ie/schema').IdeaEngineMeta;
  /** Panel: the idea's first phrase. */
  hook?: string;
  /** Stage 2: one post of a series («↻», «Серия: пн, ср 08:00»); every occurrence is still its own post. */
  series?: CalendarSeries;
  /** A story with a sticker whose time has come: it waits to be put out by hand (Telegram reminder, «Выложил»). */
  manual?: true;
  /**
   * Round 7: the time is not booked — an idea's planned hour or the day a post that waits for approval WOULD go (its idea's date, else the
   * brand's nearest free time). The card says «план 18:00» («время из плана»), never «18:00» («время публикации»).
   */
  planTime?: true;
  /** Round 2: an idea of a proposed plan nobody approved yet — «Идея · ждёт одобрения плана» (never «Черновик»). */
  proposal?: true;
  /** Version token for 409: the idea's plannedAt, or `<deliveryId>|<scheduledAt>` of every queued delivery joined with ','. */
  rev: string;
};

export type CalendarSeries = { id: string; mode: 'rule' | 'dates'; freq: 'weekly' | 'daily' | 'weekdays' | null; interval: number; byWeekday: number[]; time: string; date: string };

export type CalendarResponse = {
  serverNow: string;
  range: { from: string; to: string };
  entries: CalendarEntry[];
  brands: Array<{ slug: string; writable: boolean }>;
  /** Panel: free posting slots of the brands (week and day views draw them) and the holidays of the range. */
  slots?: CalendarSlot[];
  occasions?: CalendarOccasion[];
  /** Materials without any date: a link to the Library, not a list. */
  undatedCount: number;
  /** Round 2: posts waiting for approval per brand, over all dates (awaiting-approval.ts — the same number as the Library, the Queue and «Ждут меня»). */
  awaitingApproval?: Record<string, number>;
  partial?: { publications?: true; videos?: true };
  truncated?: true;
};

export const CALENDAR_MAX_ENTRIES = 1500;
export const CALENDAR_MAX_RANGE_DAYS = 63;
export const CALENDAR_TITLE_MAX = 90;

export type CalendarSlot = { date: string; time: string; format: 'story' | 'post' | 'carousel' | 'reel'; business: string };
export type CalendarOccasion = { id: string; date: string; name: string };
