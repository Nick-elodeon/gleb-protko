# Запросы волны 4

## От 4-0 «Публичная зона»

Своя часть: `src/lib/links/**` (`@/lib/links`), `src/app/(public)/layout.tsx`, `src/app/(public)/_components/shell.tsx`, демо `src/app/(public)/p/**`, `src/middleware.ts`, `src/lib/auth/totp.ts` + `src/lib/auth/qr.ts`, `src/components/security/**`, маршруты `api/auth/login/totp`, `api/auth/step-up`, `api/me/2fa`, страница `settings/step-up`, таблицы `client_links`, `rate_limits`, `user_totp`, `user_backup_codes` в `schema/public.ts`. Контракт для 4A/4B/4C — `docs/council/WAVE4-BRIEF.md`.

1. **Интегратор (миграция).** `drizzle/0008_wave4_0.sql` сгенерирован (`drizzle-kit generate --name wave4_0`, только CREATE TABLE/INDEX). При слиянии волны можно объединить с таблицами 4B/4C в `0008_wave4`. Новые таблицы уже в truncate `tests/setup-db.ts`.
2. **Интегратор / 0A (правки чужих файлов, сделаны в 4-0, по строке):**
   - `src/lib/mutate.ts` — в `DomainEvents` добавлены `link.viewed`, `link.submitted`.
   - `src/app/api/auth/login/route.ts` — лимит входа перенесён из памяти процесса в `rate_limits` (та же логика: 20 неудач с ip, 5 на почту+ip за 10 мин); при 2FA вместо сессии — шаг кода.
   - `src/app/login/form.tsx` — шаг «Код из приложения» + «Запомнить устройство на 30 дней».
   - `src/app/api/settings/route.ts` (смена пароля), `src/app/(app)/settings/forms.tsx` (`PasswordForm`), `src/app/api/export/[kind]/route.ts`, `src/app/(app)/settings/profile/page.tsx` (секция «Двухфакторный вход» для владельца) — step-up.
3. **3A (`src/app/(app)/autopilot/ai/actions.ts`, `src/components/ai/budget-board.tsx`).** Сделано в 4-0: `saveKeyAction`/`clearKeyAction` требуют step-up при включённой 2FA (`SettingsResult` += `stepUp?: boolean`), доска ключа повторяет действие после кода (`useStepUp`). Без 2FA поведение прежнее.
4. **4A (старая ссылка КП).** `src/app/q/[token]/route.ts` и будущая `src/app/(public)/q/[token]/page.tsx` не уживутся в одном маршруте. Предложение: 4A переносит старый обработчик в `src/app/(public)/q-legacy/[token]/route.ts`, затем 4-0/интегратор меняет в `src/middleware.ts` ветку `legacyQuote(...)` → `NextResponse.rewrite(new URL(\`/q-legacy/${token}\`, req.url))`. Новые ссылки КП — `createLink({purpose: "quote"})` (43 символа), их middleware проверяет сам.
5. **2C/1C (уведомления, по желанию 4A).** Правило «КП открыто 3 раза» / «клиент принял КП» — по событиям `link.viewed` (`views`) и пакетному `quote.accepted`; `link.submitted` приходит на любой принятый публичный POST.
