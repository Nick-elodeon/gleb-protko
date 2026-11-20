-- ============================================================================================================================
-- prod-numbers.sql — СВЕРКА ЧИСЕЛ НА БОЕВОЙ БАЗЕ. ТОЛЬКО ЧТЕНИЕ.
--
-- Запуск (на сервере):   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/prod-numbers.sql > prod-numbers.out.txt
-- Что делает: открывает транзакцию READ ONLY (любая запись невозможна), выполняет SELECT-запросы и откатывает её. Миграций, временных
--             таблиц и INSERT/UPDATE/DELETE здесь нет. Персональных данных в выводе нет: суммы, счётчики и названия поставщиков
--             рекламы (Meta/Google) в расходах.
-- Результат: пришлите prod-numbers.out.txt целиком — по нему пишется audit/04-prod-numbers.md (где реальный баг, где артефакт демо).
-- «Сегодня» берётся по Риге. Окна те же, что в audit/01-numbers-truth.md §2.1.
-- ============================================================================================================================
\set QUIET on
\pset border 1
\pset null '∅'
BEGIN READ ONLY;

select (now() at time zone 'Europe/Riga')::date                       as today,
       (now() at time zone 'Europe/Riga')::date - 1                    as yesterday,
       date_trunc('month', now() at time zone 'Europe/Riga')::date     as month_start,
       (date_trunc('month', now() at time zone 'Europe/Riga') + interval '1 month')::date as next_month_start
\gset
\echo
\echo '=== 0. Окна ==='
select :'today'::date as today, :'yesterday'::date as yesterday, :'month_start'::date as month_start;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 1. Свежесть данных рекламы: последний день и синк по платформе и источнику; валюты; строки без курса (fx_missing) ==='
select platform, source, count(*) as rows, min(date) as first_day, max(date) as last_day, max(synced_at) as last_sync,
       count(*) filter (where in_totals) as rows_in_totals, count(*) filter (where fx_missing) as rows_no_fx,
       string_agg(distinct native_currency, ',') as currencies
from ads_daily_v group by 1, 2 order by 1, 2;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 2. РАСХОД по окнам и платформам (in_totals = то, что входит в итоги экранов), центы ==='
\echo '    w14y = 14 дней по вчера (/marketing); w30t = 30 дней по сегодня (/ads сейчас); w30y = 30 дней по вчера (новый стандарт);'
\echo '    mty = месяц по вчера (/ads/money, «Сегодня»); mtt = месяц по сегодня'
with w(name, d_from, d_to) as (values
  ('w14y', :'yesterday'::date - 13, :'yesterday'::date),
  ('w30t', :'today'::date - 29,     :'today'::date),
  ('w30y', :'yesterday'::date - 29, :'yesterday'::date),
  ('mty',  :'month_start'::date,    greatest(:'month_start'::date, :'yesterday'::date)),
  ('mtt',  :'month_start'::date,    :'today'::date))
select w.name, v.platform,
       coalesce(sum(v.spend_cents) filter (where v.in_totals), 0)                           as spend_in_totals,
       coalesce(sum(v.spend_cents), 0)                                                       as spend_all_rows,
       coalesce(sum(v.spend_cents) filter (where not v.in_totals), 0)                        as spend_excluded_rows
from w left join ads_daily_v v on v.date between w.d_from and w.d_to
group by rollup (w.name, v.platform) having w.name is not null order by 1, 2;

\echo
\echo '--- 2b. то же по бизнесам (NULL = «не распределено»), окно 14 дней по вчера и месяц по вчера ---'
select 'w14y' as win, business, platform, sum(spend_cents) as spend_in_totals
from ads_daily_v where in_totals and date between :'yesterday'::date - 13 and :'yesterday'::date group by 1, 2, 3
union all
select 'mty', business, platform, sum(spend_cents)
from ads_daily_v where in_totals and date between :'month_start'::date and greatest(:'month_start'::date, :'yesterday'::date) group by 1, 2, 3
order by 1, 2 nulls last, 3;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 3. B2: ДВОЙНОЙ УЧЁТ ФАЙЛА (CSV) И API в блоке «По данным объявлений» (30 дней по сегодня, Meta, уровень объявления) ==='
\echo '    shown_now = что показывает блок сейчас (in_detail, без фильтра in_totals); counted = только in_totals; file_not_in_totals = разница (двойной учёт)'
select count(*) filter (where in_detail)                                                   as rows_shown_now,
       sum(spend_cents) filter (where in_detail)                                           as spend_shown_now,
       sum(spend_cents) filter (where in_detail and in_totals)                             as spend_counted,
       sum(spend_cents) filter (where in_detail and not in_totals and source <> 'api')     as spend_file_not_in_totals,
       sum(leads) filter (where in_detail)                                                 as leads_shown_now,
       sum(leads) filter (where in_detail and in_totals)                                   as leads_counted,
       sum(leads) filter (where in_detail and not in_totals and source <> 'api')           as leads_file_not_in_totals
from ads_daily_v where level = 'ad' and platform = 'meta' and date between :'today'::date - 29 and :'today'::date;

\echo
\echo '--- 3b. загрузки из файла по дням, которые уже покрывает API (за всё время, по месяцам) ---'
select to_char(date, 'YYYY-MM') as month, count(*) as csv_rows_shadowed, sum(spend_cents) as spend_cents
from ads_daily_v where source = 'csv' and not in_totals group by 1 order by 1 desc limit 12;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 4. ЗАЯВКИ: CRM против платформы, окно 14 дней по вчера и месяц по вчера ==='
\echo '--- 4a. CRM: сделки с рекламной меткой (source=meta_lead или campaign заполнена) и все новые сделки, по Риге ---'
select b.win, d.business,
       count(*) filter (where d.source = 'meta_lead' or d.campaign is not null)  as crm_ad_deals,
       count(*) filter (where d.source = 'meta_lead')                            as crm_meta_lead_source,
       count(*) filter (where d.campaign is not null)                            as crm_campaign_filled,
       count(*)                                                                  as all_new_deals
from (values ('w14y', (:'yesterday'::date - 13)::timestamp, (:'yesterday'::date + 1)::timestamp),
             ('mty',  :'month_start'::date::timestamp,       (greatest(:'month_start'::date, :'yesterday'::date) + 1)::timestamp)) b(win, t_from, t_to)
join deals d on (d.created_at at time zone 'Europe/Riga') >= b.t_from and (d.created_at at time zone 'Europe/Riga') < b.t_to
group by 1, 2 order by 1, 2;

\echo
\echo '--- 4b. НОВЫЕ ЛЮДИ в CRM (контакт или его первая сделка, один раз на человека), месяц по сегодня ---'
with fs as (
  select c.id, c.businesses,
         least(c.created_at, coalesce((select min(d.created_at) from deals d where d.contact_id = c.id), c.created_at)) as first_at
  from contacts c)
select b.x as business, count(*) as new_people
from fs, jsonb_array_elements_text(fs.businesses) b(x)
where (fs.first_at at time zone 'Europe/Riga')::date >= :'month_start'::date group by 1 order by 1;

\echo
\echo '--- 4c. ПЛАТФОРМА: результаты по платформам (НЕ складывать Meta и Google); окна 14д по вчера и 30д по сегодня ---'
select 'w14y' as win, platform, sum(leads) as platform_results, sum(spend_cents) as spend_cents,
       round(sum(spend_cents)::numeric / nullif(sum(leads), 0), 1) as cents_per_result
from ads_daily_v where in_totals and date between :'yesterday'::date - 13 and :'yesterday'::date group by 1, 2
union all
select 'w30t', platform, sum(leads), sum(spend_cents), round(sum(spend_cents)::numeric / nullif(sum(leads), 0), 1)
from ads_daily_v where in_totals and date between :'today'::date - 29 and :'today'::date group by 1, 2
order by 1, 2;

\echo
\echo '--- 4d. Цена клика (B5): центы на клик по платформе, 30 дней по вчера (если < 5 — старый формат показывал «0,0 €») ---'
select platform, sum(spend_cents) as spend_cents, sum(clicks) as clicks, round(sum(spend_cents)::numeric / nullif(sum(clicks), 0), 2) as cents_per_click
from ads_daily_v where in_totals and date between :'yesterday'::date - 29 and :'yesterday'::date group by 1 order by 1;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 5. ДВОЙНОЙ УЧЁТ РЕКЛАМЫ: ads_* против expenses (поставщики Meta/Google, категория marketing, флаг platform_invoice) ==='
\echo '--- 5a. подтверждённые расходы, похожие на счета платформ, по месяцам (последние 6) ---'
select to_char(spent_on, 'YYYY-MM') as month, business, platform_invoice, category,
       count(*) as n, sum(amount_cents) as amount_cents, sum(vat_cents) as vat_cents,
       string_agg(distinct supplier, ' | ') as suppliers
from expenses
where status = 'confirmed' and voided_at is null and spent_on >= (date_trunc('month', :'today'::date) - interval '5 months')::date
  and (supplier ~* '(\mmeta\M|facebook|instagram|google\s*ads|\mgoogle\M|adwords)' or platform_invoice)
group by 1, 2, 3, 4 order by 1 desc, 2 nulls last;

\echo
\echo '--- 5b. тот же месяц рядом: расход кабинетов (ads_daily_v, in_totals) против счетов платформ в expenses; overlap = и то и другое > 0 ---'
with a as (
  select to_char(date, 'YYYY-MM') as month, platform, sum(spend_cents) as ads_spend_cents
  from ads_daily_v where in_totals and date >= (date_trunc('month', :'today'::date) - interval '5 months')::date group by 1, 2),
e as (
  select to_char(spent_on, 'YYYY-MM') as month,
         case when supplier ~* '(facebook|instagram|\mmeta\M)' then 'meta' when supplier ~* '(google|adwords)' then 'google' else 'other' end as platform,
         sum(amount_cents) as invoices_net_cents, sum(amount_cents) filter (where platform_invoice) as flagged_platform_invoice_cents
  from expenses
  where status = 'confirmed' and voided_at is null and spent_on >= (date_trunc('month', :'today'::date) - interval '5 months')::date
    and (supplier ~* '(\mmeta\M|facebook|instagram|google\s*ads|\mgoogle\M|adwords)' or platform_invoice)
  group by 1, 2)
select coalesce(a.month, e.month) as month, coalesce(a.platform, e.platform) as platform, a.ads_spend_cents, e.invoices_net_cents, e.flagged_platform_invoice_cents,
       (a.ads_spend_cents > 0 and e.invoices_net_cents > 0) as overlap_possible_double_count
from a full join e on a.month = e.month and a.platform = e.platform order by 1 desc, 2;

\echo
\echo '--- 5c. все подтверждённые расходы категории marketing за месяц и что из них «не платформа» (прибавляется к рекламе в /ads/money) ---'
select to_char(spent_on, 'YYYY-MM') as month, platform_invoice,
       (supplier ~* '(\mmeta\M|facebook|instagram|google\s*ads|\mgoogle\M|adwords)') as supplier_looks_like_platform,
       count(*) as n, sum(amount_cents) as amount_cents
from expenses where status = 'confirmed' and voided_at is null and category = 'marketing'
  and spent_on >= (date_trunc('month', :'today'::date) - interval '2 months')::date
group by 1, 2, 3 order by 1 desc, 2, 3;

\echo
\echo '--- 5d. политика НДС: ответил ли бухгалтер (vat_nonrecoverable_pct пуст = /ads/money берёт 21 % по умолчанию) ---'
select business, vat_nonrecoverable_pct, vat_answered_at, legal_entity, same_legal_entity, vat_included from marketing_money_settings order by business;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 6. ДОЛГ по двум определениям ==='
\echo '--- 6a. определение v1 (/finance, «Сегодня»): остаток по ЗАКАЗАМ HomeStory, не отменённые ---'
select count(*) filter (where total > paid and stage <> 'cancelled')                                                  as orders_with_balance,
       coalesce(sum(total - paid) filter (where total > paid and stage <> 'cancelled'), 0)                            as balance_eur,
       coalesce(sum(total - paid) filter (where total > paid and stage in ('ready', 'delivery', 'done')), 0)          as balance_late_eur,
       coalesce(sum(total - paid) filter (where total > paid and stage in ('new', 'measure', 'quote')), 0)            as balance_not_yet_invoiced_stages_eur
from orders;

\echo
\echo '--- 6b. определение v2 (/finance/report): неоплаченные СЧЕТА (не draft/void) обоих бизнесов; «оплачено» по журналу payments.invoice_id ---'
with p as (select invoice_id, sum(amount) as paid_eur from payments where voided_at is null and invoice_id is not null group by 1)
select i.business, i.kind, i.status, count(*) as invoices,
       sum(i.total_cents) / 100.0                                                    as total_eur,
       sum(i.paid_cents) / 100.0                                                     as paid_by_cached_field_eur,
       sum(coalesce(p.paid_eur, 0))                                                  as paid_by_journal_eur,
       sum(i.total_cents) / 100.0 - sum(coalesce(p.paid_eur, 0))                     as balance_by_journal_eur,
       count(*) filter (where i.status = 'paid' and p.invoice_id is null)            as paid_status_without_payment_rows,
       count(*) filter (where abs(i.paid_cents - coalesce(p.paid_eur, 0) * 100) > 1) as paid_field_vs_journal_mismatch
from invoices i left join p on p.invoice_id = i.id
where i.status not in ('draft', 'void')
group by 1, 2, 3 order by 1, 2, 3;

\echo
\echo '--- 6c. пересечение определений: заказы с балансом, к которым привязан счёт (риск двойного счёта, если сложить v1 и v2) ---'
select count(distinct o.id) as orders_with_balance_and_invoice,
       coalesce(sum(o.total - o.paid) filter (where o.total > o.paid), 0) as order_balance_eur
from orders o join invoices i on i.order_id = o.id and i.status not in ('draft', 'void')
where o.stage <> 'cancelled' and o.total > o.paid;

\echo
\echo '--- 6d. статусы счетов (в коде допустимы draft/issued/partial/paid/void; «sent» и другие = брак данных) ---'
select business, status, count(*) as n from invoices group by 1, 2 order by 1, 2;

-- ---------------------------------------------------------------------------------------------------------------------------
\echo
\echo '=== 7. ПОЛУЧЕНО с оценкой Altegio и без, месяц по сегодня (по Риге), евро с PVN ==='
with b as (select (:'month_start'::date::timestamp at time zone 'Europe/Riga') as t_from, ((:'today'::date + 1)::timestamp at time zone 'Europe/Riga') as t_to),
pay as (
  select p.business, sum(p.amount) as payments_eur, sum(p.amount) filter (where p.amount < 0) as refunds_eur, count(*) as n
  from payments p, b where p.voided_at is null and p.paid_at >= b.t_from and p.paid_at < b.t_to group by 1),
alt as (
  select 'polar'::text as business,
         sum(bk.amount) filter (where bk.origin = 'altegio' and not exists (select 1 from payments pp where pp.booking_id = bk.id and pp.voided_at is null)) as altegio_unpaid_eur,
         count(*) filter (where bk.origin = 'altegio' and not exists (select 1 from payments pp where pp.booking_id = bk.id and pp.voided_at is null)) as altegio_unpaid_visits
  from bookings bk, b where bk.status = 'attended' and bk.starts_at >= b.t_from and bk.starts_at < b.t_to)
select coalesce(pay.business::text, alt.business) as business, pay.n as payments, pay.payments_eur as received_journal_eur, pay.refunds_eur as of_which_refunds_eur,
       alt.altegio_unpaid_eur, alt.altegio_unpaid_visits,
       coalesce(pay.payments_eur, 0) + coalesce(alt.altegio_unpaid_eur, 0) as old_finance_screen_received_eur
from pay full join alt on alt.business = pay.business::text order by 1;

\echo
\echo '--- 7b. та же выручка БЕЗ PVN (платёж по счёту × net/total; платёж без счёта как есть), месяц по сегодня ---'
select p.business,
       sum(case when i.total_cents > 0 then round(p.amount * 100 * i.net_cents::numeric / i.total_cents) else round(p.amount * 100) end) / 100.0 as revenue_net_eur,
       sum(p.amount) as received_gross_eur,
       count(*) filter (where p.invoice_id is not null) as payments_with_invoice
from payments p left join invoices i on i.id = p.invoice_id
where p.voided_at is null and p.paid_at >= (:'month_start'::date::timestamp at time zone 'Europe/Riga') and p.paid_at < ((:'today'::date + 1)::timestamp at time zone 'Europe/Riga')
group by 1 order by 1;

\echo
\echo '--- 7c. «Выручка» /analytics и отчёты по записям (attended + booked, включая будущие) за 30 дней — для сравнения с платежами ---'
select count(*) filter (where status in ('attended', 'booked')) as bookings, sum(amount) filter (where status in ('attended', 'booked')) as bookings_amount_eur,
       sum(amount) filter (where status = 'booked' and starts_at > now()) as of_which_future_eur
from bookings where starts_at >= now() - interval '30 days' and starts_at < now() + interval '30 days';

\echo
\echo '--- 8. «Новые заявки 0» при новых контактах: КАЖДЫЙ контакт месяца и почему он считается или нет (W2 П4, только чтение) ---'
-- Считается тот, у кого contacts.created_at (или первая сделка) в месяце И есть бизнес: в contacts.businesses, в сделке или в переписке.
-- Колонка counted_polar_or_hs = false → контакт без бизнеса (ни в businesses, ни в сделках, ни в переписке): так он не попадёт в «Новые заявки» одного бизнеса.
select c.id, c.name, c.created_at at time zone 'Europe/Riga' as created_riga, c.businesses,
       (select count(*) from deals d where d.contact_id = c.id) as deals,
       (select string_agg(distinct v.channel::text || '/' || v.business::text, ', ') from conversations v where v.contact_id = c.id) as chats,
       (jsonb_array_length(c.businesses) > 0
        or exists (select 1 from deals d where d.contact_id = c.id)
        or exists (select 1 from conversations v where v.contact_id = c.id)) as counted_polar_or_hs
from contacts c
where c.created_at >= (:'month_start'::date::timestamp at time zone 'Europe/Riga') and c.created_at < ((:'today'::date + 1)::timestamp at time zone 'Europe/Riga')
order by c.created_at;

\echo
\echo '=== Конец. Транзакция откатывается, база не менялась. ==='
ROLLBACK;
