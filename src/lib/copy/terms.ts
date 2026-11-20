/**
 * Словарь терминов (03-spec §3.5, §9; источник — audit/01-glossary.csv). Для каждого термина: человеческое название
 * и короткая подсказка «?» (RU ≤140 знаков, LV ≤140) — то, что показывает `InfoTip id="term.<ключ>"`.
 * LV — черновик, его вычитывает носитель до выпуска (спека §9). Числа владельца (`NUM_LABELS`, П4) подключены как `num.<ключ>`.
 * `InfoTip` сам берёт словарь отсюда (`tipDictionary("ru")`); `registerTips()` дополняет его (смена языка, точечные тексты).
 */
import { NUM_LABELS } from "@/lib/numbers/labels";
import type { Locale } from "@/lib/locale";

export type Term = { term: string; ru: string; tipRu: string; lv: string; tipLv: string };

export const TIP_RU_MAX = 140;
export const TIP_LV_MAX = 140;

export const TERMS = {
  ctr: { term: "CTR / Кликабельность", ru: "Кликабельность", tipRu: "Какая доля увидевших нажала на рекламу. Выше — объявление интереснее людям.", lv: "Klikšķu īpatsvars", tipLv: "Cik procentu no redzējušajiem uzklikšķināja uz reklāmas. Jo augstāk, jo interesantāk." },
  cpl: { term: "CPL / Цена лида", ru: "Цена заявки", tipRu: "Сколько евро реклама потратила на одну заявку. Меньше — лучше. Сравниваем с прошлым периодом.", lv: "Pieteikuma cena", tipLv: "Cik eiro reklāma iztērēja uz vienu pieteikumu. Jo mazāk, jo labāk." },
  cpc: { term: "CPC / Цена клика", ru: "Цена клика", tipRu: "Сколько стоит один переход на сайт из рекламы. Сам по себе не показатель успеха: смотрите на цену заявки.", lv: "Klikšķa cena", tipLv: "Cik maksā viens apmeklējums no reklāmas. Svarīgāka ir pieteikuma cena." },
  cpm: { term: "CPM / Цена 1000 показов", ru: "Цена 1000 показов", tipRu: "Во сколько обходится показать рекламу тысячу раз. Растёт — аудитория устала или конкуренция выше.", lv: "Cena par 1000 rādījumiem", tipLv: "Cik maksā parādīt reklāmu tūkstoš reižu. Pieaug, ja auditorija nogurusi." },
  roas: { term: "ROAS", ru: "Выручка на 1 € рекламы", tipRu: "Сколько евро выручки принёс каждый евро рекламы. Больше 1 — реклама окупается.", lv: "Ieņēmumi uz 1 € reklāmas", tipLv: "Cik eiro ieņēmumu atnesis katrs reklāmas eiro. Virs 1 reklāma atpelnās." },
  lead: { term: "Лид", ru: "Заявка", tipRu: "Человек, который оставил контакт или написал вам. Ещё не клиент.", lv: "Pieteikums", tipLv: "Cilvēks, kas atstājis kontaktus vai uzrakstījis jums. Vēl nav klients." },
  conversion: { term: "Конверсия", ru: "Результат (заявка, запись, оплата)", tipRu: "Целевое действие человека после рекламы: заявка, запись или оплата. Всегда пишем какое именно.", lv: "Rezultāts (pieteikums, pieraksts, apmaksa)", tipLv: "Mērķa darbība pēc reklāmas: pieteikums, pieraksts vai apmaksa. Vienmēr norādām kura." },
  creative: { term: "Креатив", ru: "Объявление (картинка и текст)", tipRu: "Само рекламное объявление: картинка или видео и текст. Сравниваем, какое приводит больше заявок.", lv: "Reklāma (attēls un teksts)", tipLv: "Pati reklāma: attēls vai video un teksts. Salīdzinām, kura atnes vairāk pieteikumu." },
  campaign: { term: "Кампания", ru: "Рекламная кампания", tipRu: "Одна рекламная цель с бюджетом и сроком, например «Запись в сауну». Внутри — несколько объявлений.", lv: "Reklāmas kampaņa", tipLv: "Viens reklāmas mērķis ar budžetu un termiņu. Iekšā ir vairākas reklāmas." },
  adset: { term: "Группа объявлений / Ad set", ru: "Набор объявлений", tipRu: "Объявления с общей аудиторией и бюджетом внутри кампании.", lv: "Reklāmu kopa", tipLv: "Reklāmas ar kopīgu auditoriju un budžetu kampaņas iekšienē." },
  reach: { term: "Охват", ru: "Сколько людей увидели", tipRu: "Число разных людей, которые увидели публикацию или рекламу. Один человек считается один раз.", lv: "Cik cilvēku redzēja", tipLv: "Dažādu cilvēku skaits, kas redzēja ierakstu vai reklāmu. Katrs tiek skaitīts vienu reizi." },
  impressions: { term: "Показы", ru: "Сколько раз показали", tipRu: "Сколько раз рекламу показали на экранах. Один человек мог увидеть её несколько раз.", lv: "Rādījumi", tipLv: "Cik reižu reklāma parādīta ekrānos. Viens cilvēks varēja redzēt vairākkārt." },
  frequency: { term: "Частота", ru: "Сколько раз в среднем видел один человек", tipRu: "Выше 3–4 — людям уже надоело, объявление стоит сменить. Считается за период.", lv: "Cik reižu vidēji redzējis cilvēks", tipLv: "Virs 3–4 cilvēkiem jau apnicis, reklāmu vērts nomainīt." },
  engagement: { term: "Вовлечённость", ru: "Реакции (лайки, комментарии, сохранения)", tipRu: "Сколько людей отреагировали на публикацию. Сравниваем с вашей обычной публикацией.", lv: "Reakcijas (patīk, komentāri, saglabāšanas)", tipLv: "Cik cilvēku reaģēja uz ierakstu. Salīdzinām ar jūsu parasto ierakstu." },
  utm: { term: "UTM-метки", ru: "Метки в ссылке", tipRu: "Приписки к ссылке, по которым видно, из какой рекламы пришёл человек. Ставятся автоматически.", lv: "Saites atzīmes", tipLv: "Piedēkļi saitei, pēc kuriem redzams, no kuras reklāmas atnāca cilvēks. Tiek pievienoti automātiski." },
  pixel: { term: "Пиксель / GP Track", ru: "Счётчик на сайте", tipRu: "Небольшой код на сайте, который сообщает рекламе, кто оставил заявку. Ставит настройщик.", lv: "Skaitītājs vietnē", tipLv: "Neliels kods vietnē, kas ziņo reklāmai, kurš atstāja pieteikumu. Uzstāda uzstādītājs." },
  webhook: { term: "Webhook / вебхук", ru: "Автоматическое уведомление между сервисами", tipRu: "Так Meta, Telegram и почта сами сообщают панели о новом сообщении или заявке. Владельцу не нужно.", lv: "Automātiskais paziņojums starp servisiem", tipLv: "Tā Meta, Telegram un e-pasts paši ziņo panelim par jaunu ziņu. Īpašniekam nav jāuztraucas." },
  token: { term: "Токен", ru: "Ключ доступа", tipRu: "Секретный «пароль» для связи панели с Meta, Google или ботом. Вводится один раз и не показывается.", lv: "Piekļuves atslēga", tipLv: "Slepena «parole» panelim saziņai ar Meta, Google vai botu. Ievada vienreiz un netiek rādīta." },
  keywords: { term: "Ключевые слова", ru: "Поисковые фразы", tipRu: "Слова, по которым ваша реклама показывается в поиске Google.", lv: "Meklēšanas frāzes", tipLv: "Vārdi, pēc kuriem jūsu reklāma tiek rādīta Google meklēšanā." },
  searchTerms: { term: "Поисковые запросы", ru: "Что искали люди", tipRu: "Что реально вводили в поиск люди, увидевшие вашу рекламу. Помогает найти лишнее.", lv: "Ko cilvēki meklēja", tipLv: "Ko cilvēki patiesībā ievadīja meklēšanā, redzot jūsu reklāmu." },
  negatives: { term: "Минус-слова", ru: "Слова-исключения", tipRu: "Слова, при которых рекламу показывать не нужно, например «бесплатно». Экономят бюджет.", lv: "Izslēgšanas vārdi", tipLv: "Vārdi, pie kuriem reklāmu rādīt nevajag, piemēram, «bez maksas». Ietaupa budžetu." },
  attribution: { term: "Атрибуция", ru: "Откуда пришла заявка", tipRu: "К какой рекламе или публикации относится заявка. Если связь не найдена, заявка «без привязки».", lv: "No kurienes nāca pieteikums", tipLv: "Pie kuras reklāmas vai ieraksta pieder pieteikums. Ja saiti neatrod, tas ir «bez piesaistes»." },
  funnel: { term: "Воронка / сквозная аналитика", ru: "Путь клиента: заявка → запись → оплата", tipRu: "Сколько людей дошло до каждого шага и сколько стоил каждый шаг. Видно, где теряем.", lv: "Klienta ceļš: pieteikums → pieraksts → apmaksa", tipLv: "Cik cilvēku sasniedza katru soli un cik tas maksāja. Redzams, kur zaudējam." },
  segment: { term: "Сегмент", ru: "Группа клиентов", tipRu: "Клиенты, подходящие под условие, например «не были 60 дней».", lv: "Klientu grupa", tipLv: "Klienti, kas atbilst nosacījumam, piemēram, «nav bijuši 60 dienas»." },
  broadcast: { term: "Рассылка", ru: "Рассылка клиентам", tipRu: "Одно сообщение многим клиентам по условию. Получают только те, кто разрешил писать, в рабочие часы.", lv: "Izsūtne klientiem", tipLv: "Viena ziņa daudziem klientiem pēc nosacījuma. Saņem tikai tie, kas atļāvuši rakstīt, darba laikā." },
  autoMessage: { term: "Автосообщение", ru: "Автоматическое сообщение клиенту", tipRu: "Само уходит после события: визит, заказ, окончание абонемента. Предпросмотр и отмена доступны.", lv: "Automātiska ziņa klientam", tipLv: "Aiziet pati pēc notikuma: vizīte, pasūtījums, abonementa beigas. Pieejams priekšskatījums." },
  pvn: { term: "PVN", ru: "НДС (PVN)", tipRu: "Налог на добавленную стоимость в Латвии. Ставки и вычеты проверяет бухгалтер.", lv: "PVN (pievienotās vērtības nodoklis)", tipLv: "Pievienotās vērtības nodoklis Latvijā. Likmes un atskaitījumus pārbauda grāmatvedis." },
  storno: { term: "Сторно", ru: "Отмена счёта", tipRu: "Счёт не удаляется: создаётся отменяющий документ со своим номером. История сохраняется.", lv: "Rēķina anulēšana", tipLv: "Rēķins netiek dzēsts: izveido anulējošu dokumentu ar savu numuru. Vēsture saglabājas." },
  quote: { term: "КП", ru: "Предложение клиенту", tipRu: "Документ с позициями и ценой, который вы отправляете клиенту. Клиент принимает по ссылке.", lv: "Piedāvājums klientam", tipLv: "Dokuments ar pozīcijām un cenu, ko sūtāt klientam. Klients apstiprina pa saiti." },
  stepUp: { term: "Step-up / 2FA / TOTP", ru: "Код подтверждения из приложения", tipRu: "Дополнительная защита для денег и опасных действий: панель просит 6-значный код из телефона.", lv: "Apstiprinājuma kods no lietotnes", tipLv: "Papildu aizsardzība naudai un bīstamām darbībām: panelis prasa 6 ciparu kodu no tālruņa." },
  oauth: { term: "OAuth / API", ru: "Подключение аккаунта", tipRu: "Безопасная связь панели с Google или Meta. Настраивает тот, кто ведёт сервер.", lv: "Konta pieslēgšana", tipLv: "Droša panelī saziņa ar Google vai Meta. Uzstāda tas, kas apkalpo serveri." },
  altegio: { term: "Altegio", ru: "Программа записи клиентов (Altegio)", tipRu: "Сервис, где ведётся запись клиентов Polar. Панель читает из него визиты.", lv: "Klientu pierakstu programma (Altegio)", tipLv: "Serviss, kur tiek veikti Polar pieraksti. Panelis no tā nolasa vizītes." },
  bankFile: { term: "camt.053 / IBAN", ru: "Банковская выписка", tipRu: "Файл из интернет-банка с движением по счёту. По нему панель сверяет оплаты.", lv: "Bankas izraksts", tipLv: "Fails no internetbankas ar kontu kustību. Pēc tā panelis sakārto maksājumus." },
  keywordPlanner: { term: "Keyword Planner", ru: "Данные Google о частоте поиска", tipRu: "Сколько раз в месяц люди ищут фразу. Помогает выбрать, на что тратить бюджет.", lv: "Google dati par meklēšanas biežumu", tipLv: "Cik reižu mēnesī cilvēki meklē frāzi. Palīdz izvēlēties, uz ko tērēt budžetu." },
  adLibrary: { term: "Ad Library", ru: "Публичная библиотека рекламы", tipRu: "Открытая база Meta: какую рекламу сейчас крутят конкуренты.", lv: "Publiskā reklāmu bibliotēka", tipLv: "Meta atklātā datubāze: kādu reklāmu pašlaik rāda konkurenti." },
  serp: { term: "SERP / выдача", ru: "Результаты поиска", tipRu: "Что показывает Google по запросу: кто на каких местах и кто рекламируется.", lv: "Meklēšanas rezultāti", tipLv: "Ko Google rāda pēc vaicājuma: kurš kurā vietā un kurš reklamējas." },
  mcc: { term: "MCC / Auction Insights", ru: "Отчёт Google о соперниках в аукционе", tipRu: "Файл из Google Ads: с кем вы делите показы и как часто вас обходят.", lv: "Google ziņojums par konkurentiem izsolē", tipLv: "Fails no Google Ads: ar ko dalāt rādījumus un cik bieži jūs apsteidz." },
  lia: { term: "LIA", ru: "Правило защиты от пустого расхода", tipRu: "Порог, при котором система поднимает тревогу: деньги уходят, а заявок нет.", lv: "Aizsardzības noteikums pret tukšu tēriņu", tipLv: "Slieksnis, pie kura sistēma ceļ trauksmi: nauda iet, bet pieteikumu nav." },
  capi: { term: "CAPI / Conversions API", ru: "Передача результатов в Meta", tipRu: "Панель сообщает Meta, что заявка стала записью или оплатой. Реклама учится находить таких людей.", lv: "Rezultātu nodošana Meta", tipLv: "Panelis ziņo Meta, ka pieteikums kļuva par pierakstu vai apmaksu. Reklāma mācās atrast tādus cilvēkus." },
  abTest: { term: "A/B-тест", ru: "Сравнение двух вариантов", tipRu: "Показываем два варианта разным людям и смотрим, какой лучше. Итог считает программа.", lv: "Divu variantu salīdzinājums", tipLv: "Rādām divus variantus dažādiem cilvēkiem un skatāmies, kurš labāks. Rezultātu aprēķina programma." },
  seo: { term: "SEO", ru: "Видимость сайта в поиске", tipRu: "Насколько легко люди находят ваш сайт в Google. Проверка даёт оценку и список исправлений.", lv: "Vietnes redzamība meklēšanā", tipLv: "Cik viegli cilvēki atrod jūsu vietni Google. Pārbaude dod vērtējumu un labojumu sarakstu." },
  clickId: { term: "gclid / fbclid", ru: "Метка клика из рекламы", tipRu: "Служебный номер клика. Нужен, чтобы отличить настоящих людей от пустых кликов.", lv: "Klikšķa atzīme no reklāmas", tipLv: "Klikšķa tehniskais numurs. Vajadzīgs, lai atšķirtu īstus cilvēkus no tukšiem klikšķiem." },
  leadForm: { term: "Lead Ads / лид-форма", ru: "Форма заявки в Facebook/Instagram", tipRu: "Форма, которую человек заполняет прямо в соцсети. Заявка сразу падает в сделки.", lv: "Pieteikuma forma Facebook/Instagram", tipLv: "Forma, ko cilvēks aizpilda tieši sociālajā tīklā. Pieteikums uzreiz nonāk darījumos." },
  hook: { term: "Hook / заход", ru: "Первая фраза", tipRu: "Первая строка или первые секунды, которые решают, будут ли смотреть дальше.", lv: "Pirmā frāze", tipLv: "Pirmā rindiņa vai pirmās sekundes, kas izlemj, vai skatīsies tālāk." },
  hold: { term: "Hold (удержание)", ru: "Досмотрели видео", tipRu: "Какая доля зрителей досмотрела видео. Выше — лучше.", lv: "Noskatījās video", tipLv: "Cik liela daļa skatītāju noskatījās video līdz beigām. Jo augstāk, jo labāk." },
  placement: { term: "Плейсмент", ru: "Где показывается реклама", tipRu: "Лента, сторис, Reels и другие места. Видно, где реклама работает лучше.", lv: "Reklāmas vieta", tipLv: "Plūsma, stāsti, Reels un citas vietas. Redzams, kur reklāma strādā labāk." },
  adAccount: { term: "Рекламный кабинет", ru: "Ваш рекламный аккаунт в Meta/Google", tipRu: "Личный кабинет, где рекламная площадка хранит ваши кампании и бюджет.", lv: "Jūsu reklāmas konts Meta/Google", tipLv: "Personīgais konts, kur reklāmas platforma glabā jūsu kampaņas un budžetu." },
  adsManager: { term: "Ads Manager", ru: "Кабинет рекламы Meta", tipRu: "Сайт Meta, где создаются и смотрятся рекламные кампании. Оттуда можно выгрузить отчёт.", lv: "Meta reklāmas kabinets", tipLv: "Meta vietne, kur veido un skata reklāmas kampaņas. No turienes var izgūt atskaiti." },
  pmax: { term: "Performance Max", ru: "Автоматическая кампания Google", tipRu: "Google сам выбирает, где показывать рекламу. Запросы видны только по кампании целиком.", lv: "Google automātiskā kampaņa", tipLv: "Google pats izvēlas, kur rādīt reklāmu. Vaicājumi redzami tikai par visu kampaņu." },
  impressionShare: { term: "Доля показов", ru: "Какую часть возможных показов вы получили", tipRu: "Если мало — реклама упирается в бюджет или в качество объявления.", lv: "Cik liela daļa iespējamo rādījumu jums", tipLv: "Ja maz, reklāma atduras pret budžetu vai reklāmas kvalitāti." },
  trackingQuality: { term: "Качество трекинга", ru: "Надёжность учёта заявок", tipRu: "Показывает, всё ли подключено, чтобы связать рекламу с заявками. Красный — цифрам верить рано.", lv: "Pieteikumu uzskaites uzticamība", tipLv: "Rāda, vai viss pieslēgts, lai sasaistītu reklāmu ar pieteikumiem. Sarkans — ciparus vēl netic." },
  allowList: { term: "Белый список", ru: "Исключения из защиты", tipRu: "Адреса и кампании, которые система не считает подозрительными, например ваш офис.", lv: "Aizsardzības izņēmumi", tipLv: "Adreses un kampaņas, ko sistēma neuzskata par aizdomīgām, piemēram, jūsu birojs." },
  autoPause: { term: "Автопауза", ru: "Автоматическая остановка рекламы", tipRu: "Система сама ставит кампанию на паузу, если деньги уходят без заявок. Решение можно отменить.", lv: "Automātiska reklāmas apturēšana", tipLv: "Sistēma pati aptur kampaņu, ja nauda iet bez pieteikumiem. Lēmumu var atcelt." },
  stopAll: { term: "Стоп всё / Выключатель", ru: "Остановить всю рекламу", tipRu: "Кнопка срочной остановки. Включить обратно может только владелец с кодом.", lv: "Apturēt visu reklāmu", tipLv: "Steidzamās apturēšanas poga. Atjaunot var tikai īpašnieks ar kodu." },
  autopilot: { term: "Автопилот / уровень", ru: "Что ИИ делает сам", tipRu: "Для каждого дела вы выбираете: только предложить, спросить вас или делать самому в лимитах.", lv: "Ko MI dara pats", tipLv: "Katrai lietai jūs izvēlaties: tikai ieteikt, pajautāt jums vai darīt pašam limitos." },
  approval: { term: "Апрув / согласование", ru: "Решение (Да / Нет)", tipRu: "Задача, которая ждёт вашего ответа: «Да», «Нет» или комментарий. Исполняет система.", lv: "Lēmums (Jā / Nē)", tipLv: "Jautājums, kas gaida jūsu atbildi: «Jā», «Nē» vai komentārs. Izpilda sistēma." },
  ai: { term: "ИИ / модель / AI", ru: "ИИ-помощник", tipRu: "Программа, которая пишет черновики и считает выводы. Решения и отправка — только после вашего «Да».", lv: "MI palīgs", tipLv: "Programma, kas raksta melnrakstus un veido secinājumus. Lēmumi un sūtīšana — tikai pēc jūsu «Jā»." },
  hypothesis: { term: "Гипотеза", ru: "Предположение для проверки", tipRu: "Идея вида «если сделать так, станет лучше». Проверяется тестом, пока не доказана.", lv: "Pieņēmums pārbaudei", tipLv: "Ideja «ja darīsim tā, būs labāk». Tiek pārbaudīta ar testu, līdz nav pierādīta." },
  verdict: { term: "Вердикт", ru: "Итог проверки", tipRu: "Что получилось: стало лучше, хуже или разницы нет. Считает программа по правилу из начала теста.", lv: "Pārbaudes rezultāts", tipLv: "Kas sanāca: labāk, sliktāk vai bez starpības. Aprēķina programma pēc noteikuma no testa sākuma." },
  metric: { term: "Метрика", ru: "Показатель", tipRu: "Число, по которому судим об успехе, например цена заявки.", lv: "Rādītājs", tipLv: "Skaitlis, pēc kura vērtējam panākumus, piemēram, pieteikuma cena." },
  threshold: { term: "Порог", ru: "Лимит", tipRu: "Граница, после которой система просит вас решить или поднимает тревогу.", lv: "Limits", tipLv: "Robeža, pēc kuras sistēma lūdz jūs izlemt vai ceļ trauksmi." },
  lesson: { term: "Урок (Lessons)", ru: "Вывод из прошлого", tipRu: "Запомненный результат: что сработало или нет. ИИ учитывает его в новых идеях.", lv: "Secinājums no pagātnes", tipLv: "Iegaumēts rezultāts: kas strādāja vai nē. MI ņem to vērā jaunās idejās." },
  sync: { term: "Синк / синхронизация", ru: "Обновление данных", tipRu: "Панель забирает свежие цифры из подключённого сервиса. Обычно ночью.", lv: "Datu atjaunināšana", tipLv: "Panelis paņem svaigus ciparus no pieslēgtā servisa. Parasti naktī." },
  audience: { term: "Аудитория", ru: "Для кого реклама", tipRu: "Какие люди видят рекламу: возраст, город, интересы.", lv: "Kam reklāma", tipLv: "Kādi cilvēki redz reklāmu: vecums, pilsēta, intereses." },
  dryRun: { term: "Сухой прогон", ru: "Пробный просмотр", tipRu: "Показывает, что произойдёт, но ничего не меняет.", lv: "Izmēģinājuma skats", tipLv: "Rāda, kas notiks, bet neko nemaina." },
  consent: { term: "Согласие на рассылки", ru: "Разрешение писать клиенту", tipRu: "Клиент сам разрешил сообщения в этом канале. Без него рассылки недоступны.", lv: "Atļauja rakstīt klientam", tipLv: "Klients pats atļāvis ziņas šajā kanālā. Bez tās izsūtnes nav pieejamas." },
  waTemplate: { term: "Шаблон WhatsApp (HSM)", ru: "Утверждённый шаблон сообщения", tipRu: "WhatsApp позволяет первым писать клиенту только по шаблону, одобренному Meta. Платно.", lv: "Apstiprināta ziņas veidne", tipLv: "WhatsApp ļauj pirmajam rakstīt klientam tikai pēc Meta apstiprinātas veidnes. Par maksu." },
  window24: { term: "24-часовое окно", ru: "Сутки после ответа клиента", tipRu: "Сутки после сообщения клиента можно писать свободно. Потом — только по шаблону.", lv: "Diennakts pēc klienta ziņas", tipLv: "Diennakti pēc klienta ziņas var rakstīt brīvi. Pēc tam — tikai pēc veidnes." },
  botApi: { term: "Bot API / chat id", ru: "Подключение Telegram-бота", tipRu: "Техническая настройка бота. Владельцу достаточно нажать «Привязать Telegram» в профиле.", lv: "Telegram bota pieslēgšana", tipLv: "Bota tehniskā uzstādīšana. Īpašniekam pietiek profilā nospiest «Piesaistīt Telegram»." },
  explorer: { term: "Explorer (уровень Google API)", ru: "Рабочий доступ к Google Ads", tipRu: "Google должен одобрить проект, иначе данные не читаются. Заявку подаёт настройщик.", lv: "Darba piekļuve Google Ads", tipLv: "Google jāapstiprina projekts, citādi dati netiek nolasīti. Pieteikumu iesniedz uzstādītājs." },
  debt: { term: "Debt / Долги", ru: "Неоплаченные заказы", tipRu: "Сумма, которую клиенты ещё должны за выполненные заказы.", lv: "Neapmaksāti pasūtījumi", tipLv: "Summa, ko klienti vēl ir parādā par izpildītiem pasūtījumiem." },
  noShow: { term: "Неявка (no-show)", ru: "Не пришёл на запись", tipRu: "Клиент записался, но не пришёл и не предупредил.", lv: "Neieradās uz pierakstu", tipLv: "Klients pierakstījās, bet neieradās un nebrīdināja." },
  erasure: { term: "Стирание данных (GDPR)", ru: "Удаление данных клиента по его просьбе", tipRu: "Клиент вправе попросить удалить его данные. Отвечаем в течение месяца, финансовые документы остаются.", lv: "Klienta datu dzēšana pēc viņa lūguma", tipLv: "Klients var lūgt dzēst savus datus. Atbildam mēneša laikā, finanšu dokumenti paliek." },
  brandKit: { term: "Бренд-кит", ru: "Стиль бренда", tipRu: "Тон, цвета, запреты и призывы. ИИ пишет тексты в вашем стиле.", lv: "Zīmola stils", tipLv: "Tonis, krāsas, aizliegumi un aicinājumi. MI raksta tekstus jūsu stilā." },
  slot: { term: "Слот (публикаций)", ru: "Время публикации", tipRu: "Удобные часы выхода постов и сторис. Кнопка «в ближайший слот» ставит пост на ближайшее.", lv: "Publicēšanas laiks", tipLv: "Ērtas ierakstu un stāstu iznākšanas stundas. Poga «tuvākajā laikā» ieliek tuvākajā." },
  journal: { term: "Журнал / Журнал действий", ru: "История действий", tipRu: "Что система сделала и когда. Любое действие можно отменить, пока возможно.", lv: "Darbību vēsture", tipLv: "Ko sistēma izdarīja un kad. Jebkuru darbību var atcelt, kamēr iespējams." },
} satisfies Record<string, Term>;

/** Слова отчёта «Деньги» для владельца (вне глоссария из 76 строк): тоже доступны как `term.<ключ>` в `InfoTip`. */
export const REPORT_TERMS = {
  cash: { term: "Cash", ru: "По поступлениям", tipRu: "Считаем деньги, которые реально пришли и ушли. Подходит, чтобы понять, сколько денег на руках.", lv: "Pēc ienākumiem", tipLv: "Skaitām naudu, kas patiešām ienāca un izgāja." },
  accrual: { term: "Accrual", ru: "По выставленным счетам", tipRu: "Считаем по счетам и готовым заказам, даже если оплата ещё не пришла. Показывает, сколько заработано за период.", lv: "Pēc izrakstītajiem rēķiniem", tipLv: "Skaitām pēc rēķiniem un gataviem pasūtījumiem, arī ja maksājums vēl nav ienācis." },
  vatOutput: { term: "PVN начисленный", ru: "НДС с ваших продаж", tipRu: "НДС, который вы включили в счета клиентам. Его нужно будет заплатить государству.", lv: "PVN no jūsu pārdošanas", tipLv: "PVN, ko iekļāvāt klientu rēķinos." },
  vatInput: { term: "PVN к вычету", ru: "НДС с ваших покупок", tipRu: "НДС, который вы заплатили поставщикам. Часть можно вычесть из налога; решает бухгалтер.", lv: "PVN no jūsu pirkumiem", tipLv: "PVN, ko samaksājāt piegādātājiem. Daļu var atskaitīt; lemj grāmatvedis." },
  receivables: { term: "Дебиторка", ru: "Нам должны", tipRu: "Деньги, которые клиенты ещё не заплатили. Одно число с «Сегодня»: остаток по заказам HomeStory, включая заказы без счёта.", lv: "Mums parādā", tipLv: "Nauda, ko klienti vēl nav samaksājuši." },
} satisfies Record<string, Term>;

/** Категории расходов, у которых в настройках нет названия: человеческое слово вместо ключа (`supplies`). */
export const EXPENSE_CATEGORY_RU: Record<string, string> = {
  supplies: "Материалы и расходники", materials: "Материалы", rent: "Аренда", utilities: "Коммунальные услуги", salary: "Зарплата", salaries: "Зарплата", taxes: "Налоги",
  advertising: "Реклама", ads: "Реклама", marketing: "Маркетинг", transport: "Транспорт", fuel: "Топливо", software: "Программы и сервисы", services: "Услуги", equipment: "Оборудование",
  food: "Питание", office: "Офис", repair: "Ремонт", other: "Прочее", misc: "Прочее", bank: "Банковские комиссии", insurance: "Страховка", cleaning: "Уборка", laundry: "Стирка",
};
export function categoryLabel(key: string, given?: string | null): string {
  const g = (given ?? "").trim();
  if (g && /[А-Яа-яЁё]/.test(g)) return g;
  return EXPENSE_CATEGORY_RU[key.toLowerCase()] ?? EXPENSE_CATEGORY_RU[g.toLowerCase()] ?? (g || (/[А-Яа-яЁё]/.test(key) ? key : "Другое"));
}

export type TermKey = keyof typeof TERMS;

/** Человеческое название термина на языке пользователя (нет LV — RU). */
export function termLabel(key: TermKey, locale: Locale = "ru"): string {
  const t = TERMS[key];
  return (locale === "lv" ? t.lv : t.ru) || t.ru;
}

/** Подсказка «?» термина на языке пользователя (нет LV — RU). */
export function termTip(key: TermKey, locale: Locale = "ru"): string {
  const t = TERMS[key];
  return (locale === "lv" ? t.tipLv : t.tipRu) || t.tipRu;
}

/** Все подсказки одного языка в виде словаря для `InfoTip`: `term.<ключ>` и `num.<ключ>`. */
export function tipDictionary(locale: Locale = "ru"): Record<string, string> {
  const d: Record<string, string> = {};
  for (const k of Object.keys(TERMS) as TermKey[]) d[`term.${k}`] = termTip(k, locale);
  for (const [k, t] of Object.entries(REPORT_TERMS)) d[`term.${k}`] = (locale === "lv" ? t.tipLv : t.tipRu) || t.tipRu;
  for (const [k, v] of Object.entries(NUM_LABELS)) d[`num.${k}`] = (locale === "lv" ? v.tipLv : v.tipRu) || v.tipRu;
  return d;
}

/** Название числа владельца (`num.<ключ>`) на языке пользователя. */
export function numLabel(key: keyof typeof NUM_LABELS, locale: Locale = "ru"): string {
  const v = NUM_LABELS[key];
  return (locale === "lv" ? v.lv : v.ru) || v.ru;
}
