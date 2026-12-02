/**
 * Панель -> «Google Ads через скрипт». Google Ads Script (ES5), копировать целиком в редактор скриптов кабинета.
 *
 * Что делает: читает статистику кабинета (кампании с долей показов, группы, ключи, поисковые запросы, разрезы по устройствам и часам)
 * и отправляет её на панель
 * подписанным запросом POST. Каждый час: последние 3 дня; раз в сутки (в час DAILY_FULL_HOUR по времени кабинета): последние 30 дней.
 * Ничего в кабинете не меняет (только чтение). Повторная отправка тех же дней безопасна: данные перезаписываются, не удваиваются.
 *
 * ВПИШИТЕ ДВЕ КОНСТАНТЫ НИЖЕ (только здесь, в редакторе Google Ads; никому не отправляйте и не вставляйте в чаты).
 */
var PANEL_URL = 'https://ВАШ-АДРЕС-ПАНЕЛИ';   // без «/» на конце, например https://panel.example.com
var INGEST_KEY = 'ВСТАВЬТЕ_СЕКРЕТ_ИЗ_RAILWAY'; // значение GOOGLE_SCRIPT_INGEST_KEY

// --- настройки (менять не обязательно)
var DAYS_HOURLY = 3;          // окно почасового запуска
var DAYS_DAILY = 30;          // окно суточного запуска
var DAILY_FULL_HOUR = 4;      // час (время кабинета), когда запуск берёт 30 дней
var FORCE_DAYS = 0;           // >0: один раз взять столько дней независимо от часа (для проверки), потом вернуть 0
var MAX_ROWS_PER_REQUEST = 2500;
var MAX_BYTES_PER_REQUEST = 2500000; // с запасом под лимит панели в 5 МБ
var ATTEMPTS = 3;

var INGEST_PATH = '/api/ads/google/ingest';
var SCHEMA_VERSION = 1;

function main() {
  if (!PANEL_URL || PANEL_URL.indexOf('https://') !== 0 || PANEL_URL.indexOf('ВАШ-') >= 0) {
    throw new Error('Не задан PANEL_URL (адрес панели, https://...).');
  }
  if (!INGEST_KEY || INGEST_KEY.indexOf('ВСТАВЬТЕ') === 0 || INGEST_KEY.length < 16) {
    throw new Error('Не задан INGEST_KEY (значение GOOGLE_SCRIPT_INGEST_KEY из Railway).');
  }
  var account = AdsApp.currentAccount();
  var tz = account.getTimeZone();
  var now = new Date();
  var hour = parseInt(Utilities.formatDate(now, tz, 'H'), 10);
  var days = FORCE_DAYS > 0 ? FORCE_DAYS : (hour === DAILY_FULL_HOUR ? DAYS_DAILY : DAYS_HOURLY);
  var to = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  var from = Utilities.formatDate(new Date(now.getTime() - (days - 1) * 86400000), tz, 'yyyy-MM-dd');
  Logger.log('Кабинет ' + account.getCustomerId() + ', ' + account.getCurrencyCode() + ', ' + tz + '. Период ' + from + ' .. ' + to + ' (' + days + ' дн.)');

  var problems = [];
  var records = [];
  collectCampaigns(records, problems, from, to);
  collect(records, problems, 'adGroups', adGroupQuery(from, to), mapAdGroup);
  collectKeywords(records, problems, from, to);
  collect(records, problems, 'searchTerms', searchTermQuery(from, to), mapSearchTerm);
  collect(records, problems, 'searchTerms', pmaxTermQuery(from, to), mapPmaxTerm, true);
  // разрезы необязательны: если Google их не отдал, остальные данные всё равно уходят
  collect(records, problems, 'breakdowns', breakdownQuery(from, to, 'segments.device'), mapDevice, true);
  collect(records, problems, 'breakdowns', breakdownQuery(from, to, 'segments.hour'), mapHour, true);

  if (problems.length && records.length === 0) {
    throw new Error('Данные не прочитаны: ' + problems.join('; '));
  }
  var batches = pack(records, {
    customerId: account.getCustomerId(), currency: account.getCurrencyCode(), timezone: tz
  });
  Logger.log('Строк: ' + records.length + ', запросов к панели: ' + batches.length);

  var sent = 0;
  for (var i = 0; i < batches.length; i++) {
    var r = post(batches[i]);
    if (r.ok) { sent++; } else { problems.push('запрос ' + (i + 1) + '/' + batches.length + ': ' + r.error); if (r.fatal) { break; } }
  }
  Logger.log('Отправлено запросов: ' + sent + ' из ' + batches.length);
  if (problems.length) {
    // не молчим: ошибка попадёт в журнал запуска и в письмо Google о неудачном скрипте
    throw new Error('Есть проблемы: ' + problems.join(' | '));
  }
}

// ---------------------------------------------------------------- GAQL

var METRICS = 'metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value';
function between(from, to) { return "segments.date BETWEEN '" + from + "' AND '" + to + "'"; }

var SHARE = 'metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share, metrics.top_impression_percentage, metrics.absolute_top_impression_percentage';
function campaignQuery(from, to, withShare) {
  return 'SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros, segments.date, ' + METRICS + (withShare ? ', ' + SHARE : '') +
    " FROM campaign WHERE " + between(from, to) + " AND campaign.status != 'REMOVED'";
}
function breakdownQuery(from, to, segment) {
  return 'SELECT campaign.id, segments.date, ' + segment + ', metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions' +
    " FROM campaign WHERE " + between(from, to) + " AND campaign.status != 'REMOVED'";
}
function adGroupQuery(from, to) {
  return 'SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id, campaign.name, segments.date, ' + METRICS +
    " FROM ad_group WHERE " + between(from, to) + " AND ad_group.status != 'REMOVED'";
}
function keywordQuery(from, to, withQuality) {
  return 'SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group.id, ad_group.name, campaign.id, campaign.name, segments.date, ' +
    METRICS + (withQuality ? ', ad_group_criterion.quality_info.quality_score, ad_group_criterion.quality_info.search_predicted_ctr, ad_group_criterion.quality_info.creative_quality_score, ad_group_criterion.quality_info.post_click_quality_score, ad_group_criterion.effective_cpc_bid_micros' : '') +
    " FROM keyword_view WHERE " + between(from, to) + " AND ad_group_criterion.status != 'REMOVED'";
}
function searchTermQuery(from, to) {
  return 'SELECT search_term_view.search_term, search_term_view.status, segments.keyword.info.text, segments.keyword.info.match_type, segments.date, campaign.id, ad_group.id, ' +
    'metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE ' + between(from, to);
}
function pmaxTermQuery(from, to) {
  return 'SELECT campaign_search_term_view.search_term, segments.date, campaign.id, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions ' +
    "FROM campaign_search_term_view WHERE " + between(from, to) + " AND campaign.advertising_channel_type = 'PERFORMANCE_MAX'";
}

// ---------------------------------------------------------------- mapping (GAQL row -> payload item)

function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
function s(v) { return (v === undefined || v === null) ? '' : String(v); }
function active(m) { return n(m.impressions) > 0 || n(m.clicks) > 0 || n(m.costMicros) > 0; }
function metricsOf(m) {
  return { costMicros: Math.round(n(m.costMicros)), impressions: n(m.impressions), clicks: n(m.clicks), conversions: n(m.conversions), conversionsValue: n(m.conversionsValue) };
}
function extend(base, add) { for (var k in add) { if (add.hasOwnProperty(k)) { base[k] = add[k]; } } return base; }

function mapCampaign(r) {
  if (!active(r.metrics)) { return null; }
  var item = extend({ id: s(r.campaign.id), name: s(r.campaign.name), status: s(r.campaign.status) }, metricsOf(r.metrics));
  if (r.campaignBudget && r.campaignBudget.amountMicros !== undefined) { item.budgetMicros = Math.round(n(r.campaignBudget.amountMicros)); }
  share(item, r.metrics);
  return { date: s(r.segments.date), kind: 'campaigns', item: item };
}
// доля показов в поиске (0..1); у кампаний не в поиске Google её не даёт — тогда поля нет
function share(item, m) {
  var map = { searchIs: 'searchImpressionShare', searchBudgetLostIs: 'searchBudgetLostImpressionShare', searchRankLostIs: 'searchRankLostImpressionShare', topImpPct: 'topImpressionPercentage', absTopImpPct: 'absoluteTopImpressionPercentage' };
  for (var k in map) {
    if (map.hasOwnProperty(k) && m[map[k]] !== undefined && m[map[k]] !== null && m[map[k]] !== '') {
      var v = Number(m[map[k]]);
      if (isFinite(v) && v >= 0 && v <= 1) { item[k] = v; }
    }
  }
}
function mapBreakdown(r, dimension, value) {
  var m = r.metrics;
  if (!active(m) || value === '' || value === 'undefined') { return null; }
  return { date: s(r.segments.date), kind: 'breakdowns', item: {
    campaignId: s(r.campaign.id), dimension: dimension, value: value, costMicros: Math.round(n(m.costMicros)), impressions: n(m.impressions), clicks: n(m.clicks), conversions: n(m.conversions) } };
}
function mapDevice(r) { return mapBreakdown(r, 'device', s(r.segments.device)); }
function mapHour(r) {
  var h = r.segments.hour;
  if (h === undefined || h === null || h === '' || !isFinite(Number(h))) { return null; }
  var x = String(Number(h));
  return mapBreakdown(r, 'hour', x.length < 2 ? '0' + x : x);
}
function mapAdGroup(r) {
  if (!active(r.metrics)) { return null; }
  return { date: s(r.segments.date), kind: 'adGroups', item: extend({
    id: s(r.adGroup.id), campaignId: s(r.campaign.id), name: s(r.adGroup.name), campaignName: s(r.campaign.name), status: s(r.adGroup.status) }, metricsOf(r.metrics)) };
}
function mapKeyword(r, qualityDate) {
  if (!active(r.metrics)) { return null; }
  var c = r.adGroupCriterion, kw = c.keyword || {};
  var item = extend({
    id: s(c.criterionId), adGroupId: s(r.adGroup.id), campaignId: s(r.campaign.id), text: s(kw.text), matchType: s(kw.matchType),
    campaignName: s(r.campaign.name), adGroupName: s(r.adGroup.name) }, metricsOf(r.metrics));
  var q = c.qualityInfo;
  // оценка качества есть смысл только за последний день: это текущее состояние, не история
  if (q && q.qualityScore !== undefined && q.qualityScore !== null && s(r.segments.date) === qualityDate) {
    item.qualityScore = n(q.qualityScore);
    item.ctr = s(q.searchPredictedCtr);
    item.adRelevance = s(q.creativeQualityScore);
    item.landing = s(q.postClickQualityScore);
    if (c.effectiveCpcBidMicros !== undefined) { item.cpcBidMicros = Math.round(n(c.effectiveCpcBidMicros)); }
  }
  return { date: s(r.segments.date), kind: 'keywords', item: item };
}
function mapSearchTerm(r) {
  var m = r.metrics;
  if (!active(m)) { return null; }
  var info = (r.segments && r.segments.keyword && r.segments.keyword.info) || {};
  return { date: s(r.segments.date), kind: 'searchTerms', item: {
    campaignId: s(r.campaign.id), adGroupId: s(r.adGroup.id), term: s(r.searchTermView.searchTerm), matchedKeyword: s(info.text), matchType: s(info.matchType),
    status: s(r.searchTermView.status), clicks: n(m.clicks), impressions: n(m.impressions), costMicros: Math.round(n(m.costMicros)), conversions: n(m.conversions) } };
}
function mapPmaxTerm(r) {
  var m = r.metrics;
  if (!active(m)) { return null; }
  return { date: s(r.segments.date), kind: 'searchTerms', item: {
    campaignId: s(r.campaign.id), adGroupId: '', term: s(r.campaignSearchTermView.searchTerm), matchedKeyword: '', clicks: n(m.clicks), impressions: n(m.impressions),
    costMicros: Math.round(n(m.costMicros)), conversions: n(m.conversions) } };
}

// ---------------------------------------------------------------- reading

function readAll(query, mapper, out) {
  var it = AdsApp.search(query);
  while (it.hasNext()) {
    var rec = mapper(it.next());
    if (rec && rec.item && (rec.item.term === undefined || rec.item.term !== '')) { out.push(rec); }
  }
}
// optional=true: a failed optional query (for example no Performance Max campaigns) is logged, not an error
function collect(records, problems, label, query, mapper, optional) {
  try { readAll(query, mapper, records); }
  catch (e) {
    Logger.log('Запрос ' + label + ' не выполнен: ' + e);
    if (!optional) { problems.push(label + ': ' + e); }
  }
}
function collectCampaigns(records, problems, from, to) {
  // сначала во временный список: при сбое на середине строки не задвоятся
  try { var tmp = []; readAll(campaignQuery(from, to, true), mapCampaign, tmp); for (var i = 0; i < tmp.length; i++) { records.push(tmp[i]); } return; }
  catch (e1) { Logger.log('Доля показов недоступна, повторяю без неё: ' + e1); }
  collect(records, problems, 'campaigns', campaignQuery(from, to, false), mapCampaign);
}
function collectKeywords(records, problems, from, to) {
  var mapper = function (r) { return mapKeyword(r, to); };
  try { readAll(keywordQuery(from, to, true), mapper, records); return; }
  catch (e1) { Logger.log('Ключи с оценкой качества недоступны, повторяю без неё: ' + e1); }
  try { readAll(keywordQuery(from, to, false), mapper, records); }
  catch (e2) { Logger.log('Запрос keywords не выполнен: ' + e2); problems.push('keywords: ' + e2); }
}

// ---------------------------------------------------------------- packing

function termKey(it) { return [it.campaignId, it.adGroupId, it.term, it.matchedKeyword].join('|'); }

// Строки одного ключа (день + запрос + ключ) складываются ДО нарезки: панель перезаписывает ключ, а не суммирует между запросами.
function merge(records) {
  var seen = {}, out = [];
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    if (r.kind !== 'searchTerms') { out.push(r); continue; }
    var k = r.date + '|' + termKey(r.item);
    if (seen[k]) {
      var a = seen[k].item, b = r.item;
      a.clicks += b.clicks; a.impressions += b.impressions; a.costMicros += b.costMicros; a.conversions += b.conversions;
    } else { seen[k] = r; out.push(r); }
  }
  return out;
}

function pack(records, head) {
  records = merge(records);
  records.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
  var batches = [], cur = [], bytes = 0;
  for (var i = 0; i < records.length; i++) {
    var size = JSON.stringify(records[i].item).length + 2;
    if (cur.length && (cur.length >= MAX_ROWS_PER_REQUEST || bytes + size > MAX_BYTES_PER_REQUEST)) { batches.push(build(cur, head)); cur = []; bytes = 0; }
    cur.push(records[i]); bytes += size;
  }
  if (cur.length) { batches.push(build(cur, head)); }
  return batches;
}

function build(recs, head) {
  var byDate = {}, order = [];
  for (var i = 0; i < recs.length; i++) {
    var r = recs[i];
    if (!byDate[r.date]) { byDate[r.date] = { date: r.date, campaigns: [], adGroups: [], keywords: [], searchTerms: [], breakdowns: [] }; order.push(r.date); }
    byDate[r.date][r.kind].push(r.item);
  }
  var days = [];
  for (var j = 0; j < order.length; j++) { days.push(byDate[order[j]]); }
  return { v: SCHEMA_VERSION, customerId: head.customerId, currency: head.currency, timezone: head.timezone, generatedAt: new Date().toISOString(), days: days };
}

// ---------------------------------------------------------------- sending

function toHex(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) { var b = (bytes[i] + 256) % 256; out += (b < 16 ? '0' : '') + b.toString(16); }
  return out;
}

// Подпись: HMAC-SHA256 от строки "<unix-секунды>.<тело>", ключ INGEST_KEY. Повторы подписываются заново (свежее время).
function post(payload) {
  var body = JSON.stringify(payload);
  var last = 'нет ответа';
  for (var attempt = 1; attempt <= ATTEMPTS; attempt++) {
    var ts = String(Math.floor(new Date().getTime() / 1000));
    var sig = toHex(Utilities.computeHmacSha256Signature(ts + '.' + body, INGEST_KEY, Utilities.Charset.UTF_8));
    var retry = true;
    try {
      var resp = UrlFetchApp.fetch(PANEL_URL + INGEST_PATH, {
        method: 'post', contentType: 'application/json', payload: body, muteHttpExceptions: true,
        headers: { 'X-GP-Timestamp': ts, 'X-GP-Signature': 'sha256=' + sig }
      });
      var code = resp.getResponseCode();
      if (code >= 200 && code < 300) { return { ok: true }; }
      last = 'HTTP ' + code + ' ' + String(resp.getContentText()).substring(0, 200);
      if (code === 404) { return { ok: false, fatal: true, error: last + ' (приём выключен: нет GOOGLE_SCRIPT_INGEST_KEY на панели или неверный PANEL_URL)' }; }
      if (code === 401) { return { ok: false, fatal: true, error: last + ' (подпись не подошла: INGEST_KEY не совпадает с панелью или часы расходятся)' }; }
      if (code === 400 || code === 413 || code === 422) { return { ok: false, fatal: false, error: last }; }
      retry = true;
    } catch (e) {
      last = 'сбой сети: ' + e;
    }
    Logger.log('Попытка ' + attempt + '/' + ATTEMPTS + ' не удалась: ' + last);
    if (retry && attempt < ATTEMPTS) { Utilities.sleep(2000 * attempt * attempt); }
  }
  return { ok: false, fatal: false, error: last };
}
