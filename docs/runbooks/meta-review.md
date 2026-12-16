# Meta App Review: app «HomeStory agent»

The app is the Meta app behind «Войти через Meta» in **Настройки → Каналы** (`kind=meta_inbox`). It lets the panel receive and answer Instagram Direct and Facebook Messenger messages of the pages/accounts that SIA «Homestory» owns (HomeStory, Polar Recovery Club). Staff reply manually; AI only drafts, a person approves every message (`src/lib/channels/*`, `src/lib/crm/channels.ts`).

## 1. Public URLs to enter in the Meta app dashboard

Domain after deploy: `https://panel.homestory-riga.com` (also served on the old `APP_URL`). All pages are public, in RU / LV / EN; `?lang=en` forces English (use it for reviewers).

| Field in Meta dashboard | Value |
|---|---|
| Privacy Policy URL | `https://panel.homestory-riga.com/privacy?lang=en` |
| Terms of Service URL | `https://panel.homestory-riga.com/terms?lang=en` |
| User data deletion: instruction URL | `https://panel.homestory-riga.com/data-deletion?lang=en` |
| User data deletion: callback URL | `<APP_URL>/api/integrations/meta/data-deletion` (existing; returns `{url, confirmation_code}` where `url` is `/data-deletion?code=…` — the public status page) |
| Deauthorize callback URL | `<APP_URL>/api/integrations/meta/deauthorize` (existing) |
| OAuth redirect URI | `<APP_URL>/api/integrations/meta/callback` (stays on `APP_URL`, never the second host) |
| App domains | the domain of `APP_URL` and `panel.homestory-riga.com` |

Webhook URL for the app (Messenger and Instagram products): `<APP_URL>/api/webhooks/meta`.

Do the «Войти через Meta» connection from the `APP_URL` host (the OAuth return always lands there, and the session cookie is per host).

## 2. Reviewer account (no code change needed)

Create it in **Настройки → Команда → Пригласить** (owner):

1. Preset **«Менеджер HomeStory»**, business **HomeStory**.
2. Section toggles: leave only **«Входящие»** on (everything else off). The reviewer then sees «Сегодня» (always on) and «Входящие» and nothing with money, clients, settings or marketing. «Что увидит» in the person card shows the result.
   - Role must be manager or staff. A **viewer cannot be given the inbox** (`nav.inbox` is false for viewers and the toggle cannot grant it). For staff roles switch the toggle on and it is granted (`src/lib/auth/sections.ts`). Covered by `tests/meta-reviewer-access.test.ts`.
3. Send the invite to a mailbox you control, set the password yourself, and put the e-mail + password in the "Test instructions" field of the App Review form (never in the repo). If 2-step sign-in is on for the account, disable it for this user or give the reviewer the code path they need.
4. Put at least two demonstration conversations in the HomeStory inbox before submitting: one Instagram Direct and one Messenger conversation with a test account (Meta also asks for a test user: add the reviewer as Tester/Admin of the app and of the Page).
5. The panel interface is in Russian or Latvian (profile language); the screencast should narrate in English. The page footer of `/privacy` etc. is in English with `?lang=en`.

## 3. Steps for the reviewer (what to click)

1. Open `https://panel.homestory-riga.com` and sign in with the test e-mail and password.
2. Left menu → **«Входящие»** (`/inbox`). The list shows the conversations of HomeStory with the channel of each. Open a conversation with the Instagram or Messenger icon (`/inbox/<id>`).
3. Read the thread: the customer's messages (arrive through the Meta webhook), name and profile id of the sender, attachments.
4. Type a reply in the box at the bottom and press the send button. This is the manual reply by a person; the message goes out through `POST /me/messages` with the Page access token. If the 24-hour window has closed, the panel refuses to send, unless the Human Agent option is on (step 6).
5. (Owner only, not needed by the reviewer) **Настройки → Каналы → «Войти через Meta»** shows the permission dialog: this is where `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `instagram_basic`, `instagram_manage_messages`, `business_management` are requested; after the login the panel lists the found Pages / Instagram accounts and the owner chooses which one serves HomeStory or Polar, then presses «Тест».
6. (Owner only) Channel card → checkbox «Отвечать до 7 дней (метка HUMAN_AGENT, если Meta разрешила)» enables Human Agent for that Page.

Record the screencast in this order: login dialog (owner) → pick Page/Instagram account → customer sends a message from the test account → it appears in «Входящие» → staff replies → the reply arrives in Instagram/Messenger.

## 4. Permissions to request and how we use each one

Each paragraph matches what the code does (Graph calls in `src/lib/content/publish/oauth.ts`, `src/lib/channels/{admin,inbound,outbound}.ts`, `src/lib/crm/channels.ts`).

**instagram_basic.** After a staff member logs in with Meta, the panel reads the Facebook Pages they manage and, for each, the connected Instagram business account (`GET /me/accounts?fields=id,name,access_token,tasks,instagram_business_account{id,username}`), so that the owner can choose which Instagram account serves which of our two businesses and so that the account name (@username) is shown in the channel settings. We do not read posts or profile data of other people with this permission in the inbox.

**instagram_manage_messages.** Receive Instagram Direct messages sent to our business accounts (webhook `object=instagram`, `messages` field, including message echoes of replies sent from the Instagram app) and show them in the shared inbox, and send a reply to the person who wrote to us (`POST /me/messages` with the Page token, or `POST graph.instagram.com/<ig-id>/messages`; text, and images/files by short-lived link). Every outgoing message is typed or approved by a member of staff; the inbox is used to answer people who wrote to us first.

**pages_show_list.** To list the Facebook Pages the logged-in staff member manages (`GET /me/accounts`) and let the owner pick the Page that serves HomeStory or Polar Recovery Club in the inbox; also used to find the Page linked to an Instagram business account.

**pages_manage_metadata.** To subscribe the chosen Page to our app's webhooks (`POST /<page>/subscribed_apps` with `messages, messaging_postbacks, message_echoes, leadgen`) and to check the subscription (`GET /me/subscribed_apps`) when the owner presses «Тест». Without it the Page's messages are not delivered to the panel.

**pages_messaging.** Receive Facebook Messenger messages sent to our Pages (webhook `messages`, `message_echoes`), read the sender's name for the contact card (`GET /<psid>?fields=first_name,last_name`), and send replies to people who wrote first (`POST /me/messages` with `messaging_type=RESPONSE`, text and attachments). Replies are written or approved by staff.

**pages_read_engagement.** Requested in the same login dialog because the Page-listing call that returns the Page access token and the linked Instagram business account (`me/accounts` with `access_token` and `instagram_business_account`) needs read access to the Page's basic metadata. The inbox does not read posts, comments or reactions with it.

**business_management.** Our Pages and Instagram accounts belong to a Meta Business portfolio; the permission is requested so that Pages and Instagram accounts managed through the business portfolio are returned by `me/accounts` and can be connected. No business assets are created or changed.

**Human Agent.** Staff sometimes answer customers after the 24-hour window (for example the next working day after a weekend). When the owner switches «Отвечать до 7 дней» on for a Page, a manual reply typed by a member of staff within 7 days of the customer's last message is sent with `messaging_type=MESSAGE_TAG` and `tag=HUMAN_AGENT` (`messengerMode` in `src/lib/channels/outbound.ts`). Later than 7 days the panel refuses to send. It is never used for automated or promotional messages.

### What is NOT requested

`pages_manage_posts`, `instagram_content_publish`, `instagram_manage_insights`, `read_insights` belong to the separate publishing login (`META_SCOPES`, not `meta_inbox`) and are not part of this review. `leadgen` webhook and WhatsApp use separate configuration.

## 5. Before pressing «Submit»

- `/privacy`, `/terms`, `/data-deletion` open without login on both hosts (`curl -I https://panel.homestory-riga.com/privacy?lang=en` → 200).
- Business verification of SIA «Homestory» is complete in Meta Business settings (reg. No. 44103132266); Advanced Access for the permissions above needs it.
- The app is in Live mode only after approval; before that the reviewer must be a Tester of the app.
- Data-deletion callback tested from the Meta dashboard («Test»): the response must contain a `url` that opens `/data-deletion?code=…` showing the status.

## 6. Server: second domain

`Caddyfile` serves `{$DOMAIN}` and `panel.homestory-riga.com` (`EXTRA_DOMAIN`). DNS: A record of `panel.homestory-riga.com` to the server. If `.env` `DOMAIN` is already `panel.homestory-riga.com`, set `EXTRA_DOMAIN=<another name>` in `.env`, otherwise Caddy sees two equal addresses and refuses the file (`deploy/sync-caddy.sh` validates first and leaves the running Caddy alone if the file is invalid).

`deploy/pull-update.sh` and `deploy/auto-update.sh` call `deploy/sync-caddy.sh`, which compares the Caddyfile on disk with the one inside the container and recreates only the `caddy` container when they differ (a bind-mounted single file is not refreshed by `git pull`, so a plain `caddy reload` would read the old text). The first time, after this commit is on the server: `sudo bash deploy/sync-caddy.sh` (the old running copy of `pull-update.sh` does not know it yet); the 5-minute auto-update timer also picks it up on its next run.

The session cookie (`psa_session`) has no `Domain`, so it works on each host separately; people sign in once per host. Redirects built with `panelUrl` stay on `panel.homestory-riga.com` when the request came through it.
