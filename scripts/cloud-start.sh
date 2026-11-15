#!/bin/sh
# Railway / any PaaS: one container runs migrations, first-time seed, the worker and the web app.
set -e
export AUTH_SECRET="${AUTH_SECRET:-$(printf %s "$DATABASE_URL" | sha256sum | cut -c1-64)}"
[ -n "$RAILWAY_PUBLIC_DOMAIN" ] && export APP_URL="${APP_URL:-https://$RAILWAY_PUBLIC_DOMAIN}"
npm run -s db:migrate
npm run -s seed
[ "$DEMO_DATA" = "1" ] && DEMO_ONCE=1 ALLOW_DEMO=1 npm run -s seed:demo || true
npm run -s worker &
exec node node_modules/next/dist/bin/next start -p "${PORT:-3000}" -H 0.0.0.0
