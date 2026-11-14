# Technical API research (as of 2026-11-14)

Legend: [CONFIRMED] = read directly on an official doc page this session. [UNCERTAIN] = conflicting, third-party, or not verifiable here. Several Meta pages returned fetch errors (ig-user/content_publishing_limit, instagram-user/insights original path, marketing-api authorization); those spots are marked.

---

## 1. Instagram Content Publishing

Docs:
- https://developers.facebook.com/docs/instagram-platform/content-publishing
- https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
- https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login
- https://developers.facebook.com/docs/graph-api/changelog

### 1.1 Versions, hosts, auth
- Graph API: latest is **v27.0** (released 2026-11-04). v26.0 (2026-07-29), v25.0 (2026-02-18, available until 2028-07-29). [CONFIRMED, changelog]. Instagram doc pages show examples with v25.0 or v27.0 or `<LATEST_API_VERSION>`. Recommendation: pin v25.0+ in an env var (e.g. `IG_GRAPH_VERSION`), unversioned calls default to an old version.
- Two login flavors:
  | | Instagram API with Instagram Login | Instagram API with Facebook Login (Business) |
  |---|---|---|
  | Host | `https://graph.instagram.com` | `https://graph.facebook.com` |
  | Token | Instagram User access token | Facebook Page access token (or user token) |
  | Publish permission | `instagram_business_content_publish` (+ `instagram_business_basic`) | `instagram_content_publish` (+ `instagram_basic`, `pages_read_engagement`; if user has Business Manager role on Page also `ads_management`, `ads_read`) |
  | Resumable upload | per docs `upload_type=resumable` listed as Facebook Login only on the overview page, but the media reference lists it generally. [UNCERTAIN] Test it. | yes |
  | Requires FB Page | no | yes (Page linked to IG professional account) |
- Video upload host: `https://rupload.facebook.com` (both).
- App must be Business type; Advanced Access needs App Review. In dev mode, only app role users work (Standard access).
- Page Publishing Authorization (PPA) / 2FA: if the linked Page requires PPA, container creation fails until completed.
- Scopes (Instagram Login): `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_messages`, `instagram_business_manage_comments`. Old `business_*` scope names were retired (Jan 2025).

### 1.2 Tokens (Instagram Login) [CONFIRMED]
1. Authorize: `https://www.instagram.com/oauth/authorize?client_id=..&redirect_uri=..&response_type=code&scope=instagram_business_basic,instagram_business_content_publish`
2. Code -> short-lived token: `POST https://api.instagram.com/oauth/access_token` with `client_id`, `client_secret`, `grant_type=authorization_code`, `redirect_uri`, `code`. Code valid 1 hour, single use. Short-lived token lifetime is ~1 hour (stated on get-started page).
3. Short -> long-lived (60 days): `GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=..&access_token=<short>` (server-side only). Returns `expires_in` ~5183944 s.
4. Refresh: `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=<long-lived>`. Requirements: token >= 24 h old, not expired, `instagram_business_basic` granted. Extends 60 days. If expired, user must re-auth. Plan: cron refresh every ~30 days.
- Facebook Login: user token -> long-lived (60 d) via `GET https://graph.facebook.com/v25.0/oauth/access_token?grant_type=fb_exchange_token&client_id&client_secret&fb_exchange_token`; Page tokens derived from a long-lived user token do not expire. (Standard FB behavior; not re-read this session. [UNCERTAIN])

### 1.3 Publishing flow (all types)
1. `POST /{IG_ID}/media` -> `{ "id": "<CONTAINER_ID>" }`
2. (video/reels/stories video) poll `GET /{CONTAINER_ID}?fields=status_code` — values: `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED` (not published within 24 h), `PUBLISHED`. Docs: poll once per minute, max 5 minutes. Images are normally ready immediately but polling is harmless. Also `status` field gives error detail.
3. `POST /{IG_ID}/media_publish` with `creation_id=<CONTAINER_ID>` -> `{ "id": "<IG_MEDIA_ID>" }`
4. Quota: `GET /{IG_ID}/content_publishing_limit?fields=quota_usage,config` (page fetch failed; shape from memory: `quota_usage`, `config.quota_total`, `config.quota_duration`). [UNCERTAIN]
- Limits: **100 API-published posts per rolling 24 h**, carousel counts as one; the same doc also says "50 posts" in the carousel section (conflict) [UNCERTAIN, assume 50 to be safe]. **Max 400 containers / 24 h**. Containers expire after 24 h. Not supported: shopping tags on some types, branded content tags (via these params use `branded_content_sponsor_ids`, max 2, FB Login only), filters.
- Published `media_type` returns `VIDEO` for reels and `IMAGE`/`VIDEO` for stories; use `media_product_type` (REELS/STORY/FEED) to discriminate.
- Media URLs: must be publicly reachable (no auth, no redirects to login, no signed-URL expiry before Meta fetches), US-ASCII URL characters; Meta cURLs them at publish/creation time. For Next.js: use object storage (S3/R2/Supabase) public or long-signed URLs, not `localhost`/Vercel preview protected URLs.

### 1.4 Per-type
**Single image**: `POST /{IG_ID}/media?image_url=..&caption=..` (omit media_type). JPEG only (MPO/JPS unsupported), 8 MB max, aspect 4:5 to 1.91:1, width 320-1440 px, sRGB. Convert PNG/WebP to JPEG server-side (sharp).
**Carousel**: each child `POST /{IG_ID}/media` with `image_url` or `video_url` + `is_carousel_item=true` (no caption/location_id on children). Then parent `media_type=CAROUSEL&children=id1,id2,...&caption=..`. Max **10** children per the media reference and publishing page (a different guide page says 20; conflict, use 10) [UNCERTAIN]. All cropped to first item's ratio (default 1:1). `is_ai_generated=true` only on the parent.
**Reels**: `media_type=REELS&video_url=..&caption=..&share_to_feed=true&cover_url=..|thumb_offset=ms&collaborators=[..]&audio_name=..`.
- Container MOV/MP4, no edit lists, moov atom at front. Video HEVC or H.264, progressive, closed GOP, 4:2:0, 23-60 fps, max width 1920, aspect 0.01:1 to 10:1 (9:16 recommended), VBR max 25 Mbps. Audio AAC max 48 kHz, mono/stereo, 128 kbps. Duration **3 s to 15 min**. File size **300 MB max** (Meta ref); a third-party doc (Ayrshare) says 1 GB [UNCERTAIN; use 300 MB]. Min res 540x960 (third-party).
- `cover_url`: public JPEG, <= 8 MB, overrides `thumb_offset` (ms, default 0). `share_to_feed`: true = Feed + Reels tab. `trial_params={"graduation_strategy":"MANUAL"|"SS_PERFORMANCE"}` for trial reels. Reels can't be carousel items.
**Stories**: `media_type=STORIES` + `image_url` or `video_url`. Image: JPEG, 8 MB, 9:16 recommended, sRGB. Video: same codecs as reels, 3-60 s, 100 MB max, aspect 0.1:1 to 10:1, 23-60 fps. Expire in 24 h. **Link, poll, location stickers cannot be published via API** [CONFIRMED]; mention without sticker is supported; `user_tags` allowed on stories (x,y optional). `collaborators` and `alt_text` not supported on stories. => No link stickers; do not design a flow around them.
**Resumable upload**: create container with `upload_type=resumable` (no video_url) -> response has `uri`. Then `POST https://rupload.facebook.com/ig-api-upload/v25.0/<CONTAINER_ID>` with headers `Authorization: OAuth <token>`, `offset: 0`, `file_size: <bytes>`, body = binary file (`--data-binary`), or header `file_url: <hosted url>` instead of a body. Success: `{"success":true,"message":"Upload successful."}`. Then poll status, then publish. Useful for Telegram-sourced videos (avoid hosting) though hosting on public URL is simpler.

### 1.5 Captions, tags, location
- `caption`: 2,200 chars max, 30 hashtags, 20 @mentions. Not on carousel children.
- `user_tags`: JSON array `[{"username":"x","x":0.5,"y":0.5}]`, x/y floats 0.01-1.0, required for images, optional for stories; not on videos inside carousels. URL-encode the JSON.
- `collaborators`: up to 3 usernames, feed image/reels/carousel only (invites; they must accept).
- `location_id`: a Facebook Page ID with location data (from Pages search); invalid ones fail with `INSTAGRAM_PLATFORM_API__INVALID_LOCATION_ID`. Not on carousel children.
- `alt_text` <= 1,000 chars, images only.
- `product_tags` max 5 (needs catalog + `instagram_shopping_tag_products`).

---

## 2. Instagram Insights (2026)

Docs:
- https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
- https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights

Endpoints (host per login type, versioned):
- Media: `GET /{MEDIA_ID}/insights?metric=a,b,c[&period=lifetime][&breakdown=...]`
- Account: `GET /{IG_ID}/insights?metric=..&period=day&metric_type=total_value|time_series&since=<unix>&until=<unix>[&breakdown=..][&timeframe=..]`
- Media list with inline basics: `GET /{IG_ID}/media?fields=id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count`.

**Deprecated (since 2025-04-21 across versions)**: `impressions` for media created after 2024-07-02 (errors; older media still ok), `plays`, `clips_replays_count`, `ig_reels_aggregated_all_plays_count`, `video_views`. Replacement: **`views`**. Account-level `impressions` also deprecated.

**Media metrics (period effectively lifetime)**
- FEED: `views, reach, saved, shares, likes, comments, total_interactions, follows, profile_visits, profile_activity, reposts, facebook_views` (+ `total_likes/total_comments/total_views` FB Login only).
- REELS: `views, reach, saved, shares, likes, comments, total_interactions, reposts, ig_reels_avg_watch_time, ig_reels_video_view_total_time, reels_skip_rate, crossposted_views, facebook_views`.
- STORY: `views, reach, replies, shares, follows, navigation, profile_visits, profile_activity, total_interactions, reposts`. Story insights only available for 24 h story life plus short period afterwards (live stories data limits [UNCERTAIN]); fewer than 5 viewers -> error code 10.
- Breakdowns: `profile_activity` with `breakdown=action_type` (BIO_LINK_CLICKED, CALL, DIRECTION, EMAIL, OTHER, TEXT); `navigation` with `breakdown=story_navigation_action_type` (SWIPE_FORWARD, TAP_BACK, TAP_EXIT, TAP_FORWARD). Request breakdown metrics in separate calls (otherwise "unknown error").
- Carousel children: no insights for items within an album; query the parent.
- Gotcha: metric requests with an unsupported metric for the media type fail the whole call; request per media_product_type.

**Account metrics**: `accounts_engaged, comments, likes, saves, shares, replies, reposts, reach, views, total_interactions, profile_links_taps, follows_and_unfollows, follower_demographics, engaged_audience_demographics` (+ `follower_count`, `online_followers` mentioned in notes).
- `metric_type=total_value` supports all; `time_series` only for `reach` (and deprecated impressions). Breakdown only with `total_value`: `media_product_type` (AD, FEED, REELS, STORY), `follow_type` (FOLLOWER, NON_FOLLOWER, UNKNOWN), `contact_button_type`.
- `period=day` for interaction metrics; `lifetime` for demographics; demographic `timeframe` now only `this_week`/`this_month` (older values dropped from v20). Demographic breakdowns: age, city, country, gender (top 45).
- `since/until` Unix timestamps; default 24 h lookback. Data delay up to 48 h; empty set rather than 0. `follower_count`/`online_followers` need >= 100 followers; `follows_and_unfollows`, `follower_demographics` need >= 100 followers.
- Follower count total: `GET /{IG_ID}?fields=followers_count,media_count`.

---

## 3. Meta Marketing API: ad insights

Docs: https://developers.facebook.com/docs/marketing-api/reference/ad-account/insights/ , https://developers.facebook.com/docs/marketing-api/get-started/authentication

- Endpoint: `GET https://graph.facebook.com/v25.0/act_<AD_ACCOUNT_ID>/insights` (also works on campaign/adset/ad ids). Reference example showed v24.0; use current.
- Params: `level=account|campaign|adset|ad`; `fields=campaign_id,campaign_name,spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,inline_link_clicks,actions,action_values,cost_per_action_type,results,cost_per_result,objective_results`; `date_preset` (today, yesterday, last_3d, last_7d, last_14d, last_28d, last_30d [default], last_90d, this_month, last_month, this_quarter, last_quarter, this_year, last_year, this_week_mon_today, last_week_mon_sun, maximum, data_maximum; `lifetime` removed, use `maximum`, <= 37 months); or `time_range={"since":"YYYY-MM-DD","until":"YYYY-MM-DD"}` (overrides preset; no Unix); `time_increment=1..90|monthly|all_days`; `breakdowns=age,gender,publisher_platform,platform_position,country...`; `action_attribution_windows`; `filtering=[{field,operator,value}]`; `limit`; `sort`.
- **Leads**: lead counts appear inside `actions` as `action_type` = `lead` (on-Facebook instant forms: `onsite_conversion.lead_grouped`; also `offsite_conversion.fb_pixel_lead`). Cost per lead appears in `cost_per_action_type` with same action_type. Doc page does not spell this out [UNCERTAIN, verify with a real account]. Note `actions` is an array of `{action_type, value}`; parse it, do not expect scalar fields.
- Permissions: `ads_read` (read-only insights); `ads_management` for writes; business-owned accounts may also need `business_management`. Standard access works for ad accounts the app's roles own; Advanced Access (App Review + Business Verification) is needed for other businesses' accounts. [Permission naming from standard Meta practice; the fetched insights page did not name it.]
- Tokens: **system user token** "does not expire" (auth doc) — create in Business Settings > System users, assign the ad account asset, generate token with `ads_read` (this app-token binding step is from general Meta practice, not re-read) [partially UNCERTAIN]. User tokens: short ~1-2 h, long-lived ~60 days.
- Errors: 613 rate limit, 3018 start date > 37 months back, 190 invalid token, 2635 deprecated version. For large pulls use async `POST /act_<id>/insights` -> `report_run_id`, poll `AdReportRun`.
- Gotchas: `reach`, `frequency`, `spend`, unique_* are "estimated"; `actions` requires the field for any `action_breakdowns`; set `use_unified_attribution_setting=true` to match Ads Manager.

---

## 4. Altegio API (international YCLIENTS)

Docs: https://developer.alteg.io/api , https://developer.alteg.io/en/b2b-v1/openapi , https://developer.alteg.io/en/appointments

- Base URL: `https://api.alteg.io/api` ; versions in path (`/v1/...`, `/v2/...`; v2 recommended for new work, but many core resources (records, clients) documented under v1).
- Auth header (single header, both tokens): `Authorization: Bearer <partner_token>, User <user_token>`. Partner-only: `Authorization: Bearer <partner_token>` (public endpoints). Partner token: account settings after developer registration in Altegio Marketplace. User token: from the app's system user (installed on the location) or via user-authorization endpoint (`data.user_token`). One token may work where the other returns 403 (different locations/permissions).
- `Accept`: the docs' example uses `application/vnd.api.v2+json` and `Content-Type: application/json` (the auth page does not mention Accept) [UNCERTAIN: also try `application/vnd.yclients.v2+json` which legacy YCLIENTS used].
- Rate limit: **200 req/min or 5 req/s per IP**; TLS 1.2+. Dates ISO 8601; durations in seconds.
- Terminology: `location_id` = legacy `company_id`/`salon_id`; `team_member_id` = legacy `staff_id`/`master_id`.
- **Records by date**: `GET /v1/records/{location_id}?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&page=1&count=N` (inclusive; also `team_member_id`, `client_id`, `created_user_id`, `c_start_date`, `c_end_date`, `changed_after`, `changed_before` (datetime), `include_consumables`, `include_finance_transactions`, `with_deleted`). Response `{success, data:[...], meta:{page,total_count}}`; record fields: `id, company_id, staff_id, visit_id, date, datetime, create_date, last_change_date, seance_length, length, attendance, visit_attendance, confirmed, deleted, paid_full, prepaid, services[{id,title,cost,discount,first_cost,amount}], staff, comment, custom_fields...`. List omits `client` object (use single-record GET or clients API) [per doc sample]. Max `count` not stated; legacy clients list max 30 — keep <= 100 and paginate.
- **Clients**: `POST /v1/locations/{location_id}/clients/search` (body: fields, filters, order_by, page, page_size; omitted `fields` => only `id`; response `meta.total_count`); `GET /v1/client/{location_id}/{id}`; `GET /v1/clients/{location_id}` deprecated (default 20, max 30 per page); visits: `POST /v1/locations/{location_id}/clients/visits/search`. Body param spec not verified [UNCERTAIN].
- **Services**: `GET /v1/locations/{location_id}/services/{service_id}` (single; `service_id` optional for list in legacy `GET /company/{id}/services`; filters `category_id`, `team_member_id`); fields: `id, title, category_id, price_min, price_max, duration, active, is_online`. List-endpoint path not verified [UNCERTAIN].
- **Staff**: `GET /v1/locations/{location_id}/team_members[/{team_member_id}]` (legacy `/staff/{location_id}`).
- Locations: `GET /v1/locations` (legacy `/companies`).

---

## 5. Telegram Bot API

Doc: https://core.telegram.org/bots/api (current Bot API version at fetch: **10.4**, 2026-11-09)
- Download: `getFile(file_id)` -> `File.file_path`; download `https://api.telegram.org/file/bot<TOKEN>/<file_path>`. **Bots can download files up to 20 MB** (cloud Bot API). Link valid >= 1 h. Filename/MIME may be lost: store them when you receive the message (Message.document.file_name, mime_type).
- Upload limits (cloud API): multipart: photos 10 MB, other files 50 MB (sendDocument, sendVideo, sendAudio 50 MB); by URL: photos 5 MB, other content 20 MB. sendPhoto: width+height <= 10000, ratio <= 20. Photos sent as `photo` are recompressed; send as document to keep original.
- Self-hosted local Bot API server: downloads unlimited, uploads up to 2000 MB. Use it if users send videos > 20 MB (e.g. reels source). Otherwise ask users to send via a link, or use a Telegram Mini App / web upload page for big files.
- Note: Telegram client-side compressed videos arrive as `video`; > 20 MB cannot be fetched.
- Inline keyboards: send `reply_markup: {inline_keyboard: [[{text, callback_data}]]}`. `callback_data` 1-64 bytes (doc fragment fetched was for a sibling type, but this is the long-standing InlineKeyboardButton limit). Button press arrives as `update.callback_query` (`id`, `from`, `message`, `data`). Must reply with `answerCallbackQuery(callback_query_id, text?<=200 chars, show_alert?, cache_time?)` to clear the spinner. Update UI with `editMessageText` (text 1-4096 chars, optional `reply_markup`) or `editMessageReplyMarkup(chat_id, message_id, reply_markup)`.
- Webhook: `POST https://api.telegram.org/bot<TOKEN>/setWebhook` params: `url` (HTTPS, required), `secret_token` (1-256 chars, `A-Za-z0-9_-`), `allowed_updates` (e.g. `["message","callback_query"]`), `drop_pending_updates`, `max_connections` (1-100, default 40), `ip_address`, `certificate`. Telegram sends header **`X-Telegram-Bot-Api-Secret-Token: <secret>`** on every request; compare in constant time and return 401/403 on mismatch. Ports: 443, 80, 88, 8443. Respond 200 fast; Telegram retries on non-2xx. In Next.js: `app/api/telegram/route.ts` with `export async function POST(req)`; read `req.headers.get('x-telegram-bot-api-secret-token')`. Webhook and getUpdates are mutually exclusive.

---

## 6. Anthropic Messages API

Docs: https://platform.claude.com/docs/en/models/overview , https://platform.claude.com/docs/en/build-with-claude/vision
- Current model IDs [CONFIRMED]: **Sonnet `claude-sonnet-5-5`** ($2/$10 per MTok, 1M context, 128K max output); **Haiku `claude-haiku-5-5`** (from $0.10/$0.50, 1M ctx, 128K out); Opus `claude-opus-5-5` ($4/$20); also `claude-fable-5-2` ($8/$40, top reasoning). Older: Sonnet 5, Sonnet 4.6, Haiku 4.5 ($1/$5, 200K). For exact aliases, query `GET https://api.anthropic.com/v1/models` (fields `id`, `lifecycle`, `line`). Aliases page: https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions (not fetched).
- Endpoint: `POST https://api.anthropic.com/v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`.
- Vision: content block `{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"..."}}` or `{"type":"url","url":"https://..."}` or `{"type":"file","file_id":"..."}` (Files API). Put images before text. Formats: jpeg, png, gif (first frame only), webp. **Max 10 MB per image (base64) on the Claude API** (5 MB on Bedrock); max 8000x8000 px (3000 px per side if > 20 images in request); max request 128 MB; up to 600 images/request for 1M-context models (100 for 200K models). Auto-downscaled: long edge 2576 px / 4784 visual tokens for Claude 4.7+; 1568 px for older. Tokens ~ ceil(w/28)*ceil(h/28). Pre-resize Telegram photos with sharp to ~1568-2576 px JPEG to save cost.
- TypeScript SDK: **`@anthropic-ai/sdk`** (`npm i @anthropic-ai/sdk`; `new Anthropic({apiKey})`; `client.messages.create({model:'claude-sonnet-5-5', max_tokens, messages})`). Package name from standard knowledge; not re-fetched this session but unchanged historically.

---

## 7. Google Business Profile posts

Docs: https://developers.google.com/my-business/content/posts-data , https://developers.google.com/my-business/content/change-log , https://developers.google.com/my-business/content/sunset-dates
- **Still available** [CONFIRMED]: `localPosts` lives in the legacy v4 surface: `POST https://mybusiness.googleapis.com/v4/accounts/{accountId}/locations/{locationId}/localPosts` (PATCH/DELETE on `.../localPosts/{id}`; list via GET). Change log shows an active 2026 update: **2026-04-07 recurring posts (`RecurrenceInfo`) added to `LocalPost`**. No deprecation notice for localPosts; only `localPosts.reportInsights` was discontinued (2023-02-20). Post metrics now come from Business Profile Performance API (`businessprofileperformance.googleapis.com/v1`) (secondary source).
- Topic types: STANDARD (update), EVENT, OFFER; CTA types BOOK, ORDER, SHOP, LEARN_MORE, SIGN_UP, CALL. Media: `media[{mediaFormat:"PHOTO", sourceUrl}]`. Product posts can't be created via API. Summary limit 1,500 chars (standard GBP limit; not on fetched page [UNCERTAIN]).
- Access: not self-serve. Google Cloud project has quota 0 until you submit the GBP API access request form (manual review, days to weeks); needs verified GBP (60+ days), website, matching GCP project number, OAuth scope `https://www.googleapis.com/auth/business.manage` (secondary source, slashpost.ai) [UNCERTAIN]. A secondary source claims v4.9 was "fully sunset April 2022" which contradicts Google's own 2026 change-log entries; trust Google.
- OAuth tokens: standard Google (refresh token, `access_type=offline`).
- Alternative if access denied: skip GBP posting or use third-party aggregator.

---

## Open items to verify with live calls
1. Carousel max (10 vs 20) and daily publish quota (100 vs 50).
2. Reels max file size (300 MB vs 1 GB).
3. `content_publishing_limit` response shape.
4. Altegio Accept header value, clients/search body, services list path.
5. Lead action_type naming per campaign objective.
6. Whether `upload_type=resumable` works with Instagram Login.
