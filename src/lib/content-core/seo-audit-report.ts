/** Pure scoring and plain-language catalog for the SEO audit report. Works on stored results (old and new). */
import type { SeoAuditResult, SeoFinding, SeoPage } from './seo-types';

export type Locale = 'ru' | 'en' | 'lv';
export type CategoryId = 'visibility' | 'titles' | 'speed' | 'content' | 'links' | 'security' | 'schema' | 'mobile' | 'languages' | 'ai';
export const CATEGORY_WEIGHTS: Record<CategoryId, number> = { visibility: 20, titles: 15, speed: 15, content: 10, links: 10, security: 8, schema: 7, mobile: 5, languages: 5, ai: 5 };
export const CATEGORY_LABELS: Record<CategoryId, Record<Locale, string>> = {
  visibility: { ru: 'Видимость в Google', en: 'Google visibility', lv: 'Redzamība Google' },
  titles: { ru: 'Заголовки и описания', en: 'Titles and descriptions', lv: 'Virsraksti un apraksti' },
  speed: { ru: 'Скорость', en: 'Speed', lv: 'Ātrums' },
  content: { ru: 'Содержимое', en: 'Content', lv: 'Saturs' },
  links: { ru: 'Ссылки', en: 'Links', lv: 'Saites' },
  security: { ru: 'Безопасность', en: 'Security', lv: 'Drošība' },
  schema: { ru: 'Разметка для поиска', en: 'Search markup', lv: 'Meklēšanas marķējums' },
  mobile: { ru: 'Мобильная версия', en: 'Mobile', lv: 'Mobilā versija' },
  languages: { ru: 'Языки', en: 'Languages', lv: 'Valodas' },
  ai: { ru: 'Видимость для ИИ', en: 'AI visibility', lv: 'Redzamība MI meklēšanā' },
};

type Text = readonly [title: string, why: string, how: string];
type Entry = { category: CategoryId; impact: 1 | 2 | 3 | 4 | 5; effort: 1 | 2 | 3; scope: 'page' | 'site'; v2?: true; weight?: 0; ru: Text; en: Text; lv: Text };

const E = (category: CategoryId, impact: Entry['impact'], effort: Entry['effort'], scope: Entry['scope'], ru: Text, en: Text, lv: Text, extra: Partial<Entry> = {}): Entry => ({ category, impact, effort, scope, ru, en, lv, ...extra });

export const CATALOG: Record<string, Entry> = {
  'page-http-error': E('visibility', 5, 2, 'page',
    ['Страница отдаёт ошибку', 'Посетители и Google видят «ошибку» вместо страницы: вы теряете клиентов и позиции.', 'Восстановите страницу или уберите на неё ссылки и запись из sitemap.'],
    ['A page returns an error', 'Visitors and Google see an error instead of your page, so you lose customers and rankings.', 'Restore the page or remove the links and sitemap entry pointing to it.'],
    ['Lapa rāda kļūdu', 'Apmeklētāji un Google redz kļūdu, nevis lapu, tāpēc zūd klienti un pozīcijas.', 'Atjaunojiet lapu vai noņemiet uz to ejošās saites un ierakstu no sitemap.']),
  'page-non-200': E('visibility', 2, 2, 'page',
    ['Страница отвечает не «200 ОК»', 'Нестандартный ответ может означать перенаправление или временную проблему.', 'Проверьте, должен ли адрес отвечать именно так.'],
    ['A page does not answer “200 OK”', 'An unusual answer can mean a redirect or a temporary problem.', 'Check whether the address should answer like this.'],
    ['Lapa neatbild ar “200 OK”', 'Neparasta atbilde var norādīt uz pāradresāciju vai īslaicīgu problēmu.', 'Pārbaudiet, vai adresei tā jāatbild.']),
  'redirected-url': E('visibility', 1, 1, 'page',
    ['Адрес ведёт через перенаправление', 'Лишние переходы замедляют сайт и размывают вес страниц.', 'В меню и sitemap указывайте конечный адрес.'],
    ['An address goes through a redirect', 'Extra hops slow the site down and dilute page strength.', 'Use the final address in menus and the sitemap.'],
    ['Adrese iet caur pāradresāciju', 'Papildu pāreja palēnina vietni un mazina lapu svaru.', 'Izvēlnēs un sitemap norādiet galīgo adresi.']),
  'page-unavailable': E('visibility', 4, 3, 'page',
    ['Страница не открылась', 'Сервер не ответил вовремя или соединение не удалось.', 'Проверьте хостинг, DNS и сертификат.'],
    ['A page did not open', 'The server did not answer in time or the connection failed.', 'Check hosting, DNS and the certificate.'],
    ['Lapa neatvērās', 'Serveris laikus neatbildēja vai savienojums neizdevās.', 'Pārbaudiet hostingu, DNS un sertifikātu.']),
  'internal-link-http-error': E('links', 3, 1, 'page',
    ['Ссылка ведёт на сломанную страницу', 'Клиент попадает на ошибку и уходит, Google считает сайт неухоженным.', 'Исправьте ссылку или восстановите страницу.'],
    ['A link leads to a broken page', 'The customer lands on an error and leaves; Google sees a neglected site.', 'Fix the link or restore the page.'],
    ['Saite ved uz bojātu lapu', 'Klients nonāk kļūdā un aiziet; Google redz nesakoptu vietni.', 'Salabojiet saiti vai atjaunojiet lapu.']),
  'title-missing': E('titles', 5, 1, 'page',
    ['У страницы нет заголовка (title)', 'Это главная строка в выдаче Google. Без неё страницу трудно найти и на неё не кликают.', 'Добавьте уникальный заголовок до 60 символов: что это и для кого.'],
    ['A page has no title', 'It is the main line in Google results. Without it the page is hard to find and nobody clicks.', 'Add a unique title up to 60 characters: what it is and who it is for.'],
    ['Lapai nav virsraksta (title)', 'Tā ir galvenā rinda Google rezultātos. Bez tās lapu grūti atrast un uz to neklikšķina.', 'Pievienojiet unikālu virsrakstu līdz 60 rakstzīmēm: kas tas ir un kam paredzēts.']),
  'title-long': E('titles', 2, 1, 'page',
    ['Заголовок слишком длинный', 'Google обрежет его, и самое важное может не поместиться.', 'Сократите до 50–60 символов, главное слово в начале.'],
    ['The title is too long', 'Google will cut it off and the key words may not fit.', 'Shorten it to 50–60 characters, key words first.'],
    ['Virsraksts ir pārāk garš', 'Google to apgriezīs, un svarīgākais var neietilpt.', 'Saīsiniet līdz 50–60 rakstzīmēm, galvenos vārdus liekot sākumā.']),
  'title-short': E('titles', 1, 1, 'page',
    ['Заголовок слишком короткий', 'Короткий заголовок не объясняет, о чём страница.', 'Добавьте, что вы предлагаете и где.'],
    ['The title is too short', 'A short title does not explain what the page is about.', 'Add what you offer and where.'],
    ['Virsraksts ir pārāk īss', 'Īss virsraksts neizskaidro, par ko ir lapa.', 'Pievienojiet, ko piedāvājat un kur.']),
  'description-missing': E('titles', 3, 1, 'page',
    ['Нет описания страницы', 'Без описания Google подставляет случайный кусок текста, и привлекательность в выдаче падает.', 'Напишите описание 70–160 символов с пользой и призывом.'],
    ['No page description', 'Without it Google picks a random snippet and the result looks less attractive.', 'Write a 70–160 character description with the benefit and a call to action.'],
    ['Nav lapas apraksta', 'Bez tā Google izvēlas nejaušu teksta fragmentu, un rezultāts kļūst mazāk pievilcīgs.', 'Uzrakstiet 70–160 rakstzīmju aprakstu ar ieguvumu un aicinājumu.']),
  'description-duplicate-tag': E('titles', 2, 1, 'page',
    ['Описание указано несколько раз', 'Поисковик может выбрать неверное описание.', 'Оставьте один тег description.'],
    ['The description is set more than once', 'A search engine may pick the wrong one.', 'Keep a single description tag.'],
    ['Apraksts norādīts vairākas reizes', 'Meklētājs var izvēlēties nepareizo.', 'Atstājiet vienu description tagu.']),
  'description-long': E('titles', 1, 1, 'page',
    ['Описание слишком длинное', 'Google обрежет конец.', 'Сократите до 160 символов.'],
    ['The description is too long', 'Google will cut the end.', 'Shorten it to 160 characters.'],
    ['Apraksts ir pārāk garš', 'Google nogriezīs beigas.', 'Saīsiniet līdz 160 rakstzīmēm.']),
  'description-short': E('titles', 1, 1, 'page',
    ['Описание слишком короткое', 'Мало слов, чтобы убедить кликнуть.', 'Добавьте пользу и призыв к действию.'],
    ['The description is too short', 'Too few words to convince someone to click.', 'Add the benefit and a call to action.'],
    ['Apraksts ir pārāk īss', 'Pārāk maz vārdu, lai pārliecinātu noklikšķināt.', 'Pievienojiet ieguvumu un aicinājumu.']),
  'duplicate-title': E('titles', 3, 2, 'page',
    ['Одинаковые заголовки у разных страниц', 'Google не понимает, какую из страниц показывать, и страницы мешают друг другу.', 'Сделайте заголовок каждой страницы уникальным.'],
    ['Different pages share a title', 'Google cannot tell which page to show and the pages compete with each other.', 'Give every page a unique title.'],
    ['Dažādām lapām ir vienāds virsraksts', 'Google nezina, kuru lapu rādīt, un lapas savstarpēji konkurē.', 'Padariet katras lapas virsrakstu unikālu.']),
  'duplicate-description': E('titles', 2, 2, 'page',
    ['Одинаковые описания у разных страниц', 'В выдаче страницы выглядят одинаково, это снижает клики.', 'Напишите отдельное описание для каждой страницы.'],
    ['Different pages share a description', 'Pages look identical in results, which lowers clicks.', 'Write a separate description for every page.'],
    ['Dažādām lapām ir vienāds apraksts', 'Rezultātos lapas izskatās vienādi, tas samazina klikšķus.', 'Uzrakstiet atsevišķu aprakstu katrai lapai.']),
  'canonical-multiple': E('visibility', 4, 2, 'page',
    ['Указано несколько «главных адресов» страницы', 'Google получает противоречивые подсказки и может игнорировать обе.', 'Оставьте один canonical.'],
    ['Several “main addresses” are declared', 'Google gets conflicting hints and may ignore both.', 'Keep one canonical.'],
    ['Norādītas vairākas “galvenās adreses”', 'Google saņem pretrunīgus signālus un var ignorēt abus.', 'Atstājiet vienu canonical.']),
  'canonical-missing': E('visibility', 1, 2, 'page',
    ['Не указан главный адрес страницы (canonical)', 'Если у страницы есть копии с параметрами, поисковик может их смешать.', 'Добавьте canonical на саму страницу.'],
    ['No canonical address is set', 'If copies with parameters exist, a search engine can mix them up.', 'Add a self-referencing canonical.'],
    ['Nav norādīta galvenā adrese (canonical)', 'Ja pastāv kopijas ar parametriem, meklētājs tās var sajaukt.', 'Pievienojiet canonical uz pašu lapu.']),
  'canonical-out-of-scope': E('visibility', 3, 2, 'page',
    ['Главный адрес указывает на другой сайт', 'Google может убрать вашу страницу из выдачи в пользу чужой.', 'Проверьте, что canonical ведёт на ваш домен.'],
    ['The main address points to another site', 'Google may drop your page in favour of that one.', 'Make sure canonical points to your own domain.'],
    ['Galvenā adrese norāda uz citu vietni', 'Google var izslēgt jūsu lapu par labu citai.', 'Pārliecinieties, ka canonical ved uz jūsu domēnu.']),
  'canonical-differs': E('visibility', 2, 2, 'page',
    ['Главный адрес отличается от адреса страницы', 'Это нормально для копий, но опасно, если сделано случайно.', 'Убедитесь, что так задумано.'],
    ['The main address differs from the page address', 'Fine for copies, risky if it happened by accident.', 'Make sure it is intended.'],
    ['Galvenā adrese atšķiras no lapas adreses', 'Kopijām tas ir normāli, bet bīstami, ja noticis nejauši.', 'Pārliecinieties, ka tā ir bijis iecerēts.']),
  'duplicate-canonical': E('visibility', 2, 2, 'page',
    ['Несколько страниц указывают на один главный адрес', 'Лишние страницы пропадут из выдачи.', 'Проверьте, что объединение намеренное.'],
    ['Several pages point to one main address', 'The extra pages will drop out of results.', 'Check that merging them is intended.'],
    ['Vairākas lapas norāda uz vienu galveno adresi', 'Papildu lapas pazudīs no rezultātiem.', 'Pārbaudiet, vai apvienošana ir apzināta.']),
  'noindex': E('visibility', 5, 1, 'page',
    ['Страница закрыта от Google (noindex)', 'Google не покажет эту страницу вообще. Если закрыто случайно, вы невидимы.', 'Уберите noindex, если страница должна находиться в поиске.'],
    ['A page is hidden from Google (noindex)', 'Google will not show it at all. If this is accidental, you are invisible.', 'Remove noindex if the page should be searchable.'],
    ['Lapa paslēpta no Google (noindex)', 'Google to nerādīs nemaz. Ja tas noticis nejauši, jūs esat neredzams.', 'Noņemiet noindex, ja lapai jābūt atrodamai.']),
  'h1-count': E('content', 3, 1, 'page',
    ['Нет одного главного заголовка (H1)', 'Главный заголовок помогает посетителю и поиску понять тему страницы.', 'Оставьте ровно один H1 с главной темой.'],
    ['There is not exactly one main heading (H1)', 'The main heading tells visitors and search what the page is about.', 'Keep exactly one H1 with the main topic.'],
    ['Nav tieši viena galvenā virsraksta (H1)', 'Galvenais virsraksts palīdz apmeklētājam un meklētājam saprast lapas tēmu.', 'Atstājiet tieši vienu H1 ar galveno tēmu.']),
  'image-alt-missing': E('content', 2, 2, 'page',
    ['У картинок нет описания (alt)', 'Люди с плохим зрением и поиск по картинкам не понимают, что на фото.', 'Добавьте короткие alt к содержательным картинкам.'],
    ['Images have no description (alt)', 'People with low vision and image search cannot tell what is shown.', 'Add short alt text to meaningful images.'],
    ['Attēliem nav apraksta (alt)', 'Cilvēki ar vāju redzi un attēlu meklēšana nesaprot, kas redzams.', 'Pievienojiet īsu alt nozīmīgiem attēliem.']),
  'orphan-candidate': E('links', 2, 2, 'page',
    ['На страницу не ведёт ни одна ссылка', 'Посетители и Google могут её не найти.', 'Добавьте ссылку из меню или связанной страницы.'],
    ['No link leads to the page', 'Visitors and Google may never find it.', 'Link to it from the menu or a related page.'],
    ['Uz lapu neved neviena saite', 'Apmeklētāji un Google to var neatrast.', 'Pievienojiet saiti no izvēlnes vai saistītas lapas.']),
  'hreflang-language-invalid': E('languages', 3, 2, 'page',
    ['Неверный код языка в hreflang', 'Google не сможет показать нужную языковую версию.', 'Используйте коды вроде lv, ru, en.'],
    ['Invalid language code in hreflang', 'Google cannot serve the right language version.', 'Use codes such as lv, ru, en.'],
    ['Nederīgs valodas kods hreflang', 'Google nevarēs parādīt pareizo valodas versiju.', 'Izmantojiet kodus, piemēram, lv, ru, en.']),
  'hreflang-self-missing': E('languages', 2, 2, 'page',
    ['В языковых ссылках нет самой страницы', 'Набор языковых версий считается неполным.', 'Добавьте ссылку страницы на саму себя.'],
    ['Language links omit the page itself', 'The set of language versions is seen as incomplete.', 'Add a self-reference.'],
    ['Valodu saitēs nav pašas lapas', 'Valodu versiju kopa tiek uzskatīta par nepilnīgu.', 'Pievienojiet saiti uz pašu lapu.']),
  'hreflang-not-reciprocal': E('languages', 3, 2, 'page',
    ['Языковые версии не ссылаются друг на друга', 'Google игнорирует такие связки, и клиенты видят не тот язык.', 'Добавьте обратные ссылки между версиями.'],
    ['Language versions do not link back', 'Google ignores such pairs and customers see the wrong language.', 'Add return links between versions.'],
    ['Valodu versijas nesaistās savstarpēji', 'Google šādus pārus ignorē, un klienti redz nepareizo valodu.', 'Pievienojiet atgriezeniskās saites starp versijām.']),
  'hreflang-target-unavailable': E('languages', 3, 2, 'page',
    ['Языковая версия недоступна', 'Ссылка ведёт на страницу, которая не открывается.', 'Исправьте адрес языковой версии.'],
    ['A language version is unavailable', 'The link leads to a page that does not open.', 'Fix the language version address.'],
    ['Valodas versija nav pieejama', 'Saite ved uz lapu, kas neatveras.', 'Salabojiet valodas versijas adresi.']),
  'hreflang-out-of-scope': E('languages', 1, 1, 'page',
    ['Языковая версия на другом домене', 'Мы не проверяем чужие домены.', 'Проверьте её вручную.'],
    ['A language version lives on another domain', 'We do not check foreign domains.', 'Check it manually.'],
    ['Valodas versija citā domēnā', 'Mēs citus domēnus nepārbaudām.', 'Pārbaudiet to manuāli.']),
  'json-ld-invalid': E('schema', 3, 2, 'page',
    ['Ошибка в разметке для поиска (JSON-LD)', 'Google не сможет прочитать данные о компании или товаре.', 'Исправьте синтаксис и проверьте в Rich Results Test.'],
    ['Error in search markup (JSON-LD)', 'Google cannot read your business or product data.', 'Fix the syntax and test it in the Rich Results Test.'],
    ['Kļūda meklēšanas marķējumā (JSON-LD)', 'Google nevar nolasīt datus par uzņēmumu vai preci.', 'Salabojiet sintaksi un pārbaudiet Rich Results Test.']),
  'robots-not-found': E('visibility', 1, 1, 'site',
    ['Нет файла robots.txt', 'Это допустимо, но файл помогает направлять поисковых роботов.', 'Создайте robots.txt и укажите в нём sitemap.'],
    ['No robots.txt file', 'Allowed, but the file helps guide search robots.', 'Create robots.txt and list your sitemap in it.'],
    ['Nav robots.txt faila', 'Tas ir pieļaujams, taču fails palīdz virzīt meklētājrobotus.', 'Izveidojiet robots.txt un norādiet tajā sitemap.']),
  'robots-unavailable': E('visibility', 5, 2, 'site',
    ['Файл robots.txt недоступен', 'Если робот не может его прочитать, он может не заходить на сайт совсем.', 'Проверьте, что /robots.txt открывается и отдаёт 200.'],
    ['robots.txt is unavailable', 'If robots cannot read it they may stay away from the site.', 'Make sure /robots.txt opens and answers 200.'],
    ['robots.txt nav pieejams', 'Ja roboti to nevar nolasīt, tie var vispār neapmeklēt vietni.', 'Pārliecinieties, ka /robots.txt atveras un atbild 200.']),
  'sitemap-unavailable': E('visibility', 2, 2, 'site',
    ['Карту сайта не удалось прочитать', 'Google медленнее находит новые страницы.', 'Проверьте адрес и формат sitemap.'],
    ['The sitemap could not be read', 'Google finds new pages more slowly.', 'Check the sitemap address and format.'],
    ['Vietnes karti neizdevās nolasīt', 'Google jaunas lapas atrod lēnāk.', 'Pārbaudiet sitemap adresi un formātu.']),
  'sitemap-missing': E('visibility', 3, 1, 'site', 
    ['У сайта нет карты (sitemap)', 'Google медленнее находит страницы и может пропустить часть.', 'Создайте sitemap.xml и укажите его в robots.txt.'],
    ['The site has no sitemap', 'Google finds pages more slowly and may miss some.', 'Create sitemap.xml and list it in robots.txt.'],
    ['Vietnei nav sitemap', 'Google lapas atrod lēnāk un daļu var palaist garām.', 'Izveidojiet sitemap.xml un norādiet to robots.txt.'], { v2: true }),
  'robots-blocked-page': E('visibility', 1, 1, 'page',
    ['Страница закрыта в robots.txt', 'Роботы туда не заходят; мы её не проверяли.', 'Если она должна быть в поиске, измените правила.'],
    ['A page is blocked in robots.txt', 'Robots stay out; we did not check it.', 'If it should be searchable, change the rules.'],
    ['Lapa bloķēta robots.txt', 'Roboti tur neiet; mēs to nepārbaudījām.', 'Ja tai jābūt meklējamai, mainiet noteikumus.']),
  'internal-links-sampled': E('links', 1, 1, 'page', ['Проверена часть ссылок', 'Страница содержит много ссылок; проверена выборка.', 'Действий не требуется.'], ['Only some links were checked', 'The page has many links; a sample was checked.', 'No action needed.'], ['Pārbaudīta daļa saišu', 'Lapā ir daudz saišu; pārbaudīts paraugs.', 'Darbība nav nepieciešama.'], { weight: 0 }),
  'hreflang-sampled': E('languages', 1, 1, 'page', ['Проверена часть языковых ссылок', 'Языковых ссылок много; проверена выборка.', 'Действий не требуется.'], ['Only some language links were checked', 'Many language links; a sample was checked.', 'No action needed.'], ['Pārbaudīta daļa valodu saišu', 'Valodu saišu ir daudz; pārbaudīts paraugs.', 'Darbība nav nepieciešama.'], { weight: 0 }),
  'viewport-missing': E('mobile', 4, 1, 'page',
    ['Страница не подстроена под телефон', 'Большинство клиентов приходят с телефона; Google понижает такие сайты.', 'Добавьте meta viewport и адаптивную вёрстку.'],
    ['The page is not adapted to phones', 'Most customers browse on phones and Google ranks such sites lower.', 'Add the viewport meta tag and a responsive layout.'],
    ['Lapa nav pielāgota tālrunim', 'Lielākā daļa klientu pārlūko tālrunī, un Google šādas vietnes pazemina.', 'Pievienojiet viewport meta tagu un adaptīvu izkārtojumu.'], { v2: true }),
  'lang-missing': E('languages', 2, 1, 'page',
    ['Не указан язык страницы', 'Браузеры и читалки хуже понимают текст, поиск реже показывает его нужной аудитории.', 'Добавьте lang в тег html, например lang="lv".'],
    ['The page language is not set', 'Browsers and screen readers handle the text worse and search targets it less well.', 'Add lang to the html tag, for example lang="lv".'],
    ['Nav norādīta lapas valoda', 'Pārlūki un ekrāna lasītāji tekstu apstrādā sliktāk, un meklētājs to retāk rāda īstajai auditorijai.', 'Pievienojiet lang html tagam, piemēram, lang="lv".'], { v2: true }),
  'og-incomplete': E('titles', 2, 1, 'page',
    ['Ссылка некрасиво выглядит в соцсетях', 'Нет картинки или текста для предпросмотра в Facebook, Instagram и мессенджерах.', 'Добавьте теги og:title, og:description, og:image.'],
    ['The link looks plain when shared', 'No picture or text for previews in Facebook, Instagram and messengers.', 'Add og:title, og:description and og:image tags.'],
    ['Saite koplietojot izskatās neizteiksmīga', 'Nav attēla vai teksta priekšskatījumam Facebook, Instagram un ziņojumapmaiņas lietotnēs.', 'Pievienojiet og:title, og:description un og:image.'], { v2: true }),
  'thin-content': E('content', 3, 3, 'page',
    ['На странице слишком мало текста', 'Google и клиентам нечего читать, страница редко попадает в топ.', 'Добавьте полезный текст: для кого, цены, ответы на вопросы.'],
    ['The page has very little text', 'There is little for Google or customers to read, so it rarely ranks.', 'Add useful text: who it is for, prices, answers to questions.'],
    ['Lapā ir pārāk maz teksta', 'Google un klientiem nav ko lasīt, tāpēc lapa reti nonāk augšgalā.', 'Pievienojiet noderīgu tekstu: kam paredzēts, cenas, atbildes uz jautājumiem.'], { v2: true }),
  'h2-missing': E('content', 1, 1, 'page',
    ['Длинный текст без подзаголовков', 'Его трудно читать, а поиску трудно понять структуру.', 'Разбейте текст подзаголовками H2.'],
    ['Long text without subheadings', 'Hard to read, and search struggles to see the structure.', 'Break the text up with H2 subheadings.'],
    ['Garš teksts bez apakšvirsrakstiem', 'To grūti lasīt, un meklētājam grūti saprast struktūru.', 'Sadaliet tekstu ar H2 apakšvirsrakstiem.'], { v2: true }),
  'mixed-content': E('security', 4, 2, 'page',
    ['Часть страницы грузится по небезопасному http', 'Браузер может показать предупреждение или заблокировать картинки и скрипты.', 'Переведите все ресурсы на https.'],
    ['Part of the page loads over insecure http', 'The browser may warn visitors or block images and scripts.', 'Move all resources to https.'],
    ['Daļa lapas ielādējas pa nedrošu http', 'Pārlūks var brīdināt apmeklētājus vai bloķēt attēlus un skriptus.', 'Pārnesiet visus resursus uz https.'], { v2: true }),
  'slow-response': E('speed', 4, 3, 'page',
    ['Сервер отвечает медленно', 'Каждая лишняя секунда теряет посетителей, и Google это учитывает.', 'Включите кэш и сжатие или смените хостинг.'],
    ['The server answers slowly', 'Every extra second loses visitors and Google takes it into account.', 'Turn on caching and compression, or change hosting.'],
    ['Serveris atbild lēni', 'Katra papildu sekunde zaudē apmeklētājus, un Google to ņem vērā.', 'Ieslēdziet kešatmiņu un saspiešanu vai nomainiet hostingu.'], { v2: true }),
  'heavy-html': E('speed', 2, 3, 'page',
    ['Страница очень тяжёлая', 'Телефонам со слабым интернетом она грузится долго.', 'Уберите лишнюю разметку и встроенные данные.'],
    ['The page is very heavy', 'It loads slowly on phones with weak internet.', 'Remove extra markup and inline data.'],
    ['Lapa ir ļoti smaga', 'Tālruņiem ar vāju internetu tā ielādējas ilgi.', 'Noņemiet lieko marķējumu un iebūvētos datus.'], { v2: true }),
  'ai-bots-blocked': E('ai', 2, 1, 'site',
    ['ИИ-боты закрыты в robots.txt', 'ChatGPT, Claude и другие не смогут цитировать ваш сайт в ответах.', 'Если хотите появляться в ответах ИИ, откройте ботов; если нет, оставьте.'],
    ['AI bots are blocked in robots.txt', 'ChatGPT, Claude and others cannot cite your site in answers.', 'Open them if you want to appear in AI answers; otherwise leave it.'],
    ['MI roboti bloķēti robots.txt', 'ChatGPT, Claude un citi nevarēs citēt jūsu vietni atbildēs.', 'Atveriet tos, ja vēlaties parādīties MI atbildēs; ja nē, atstājiet.'], { v2: true }),
  'llms-txt-missing': E('ai', 1, 1, 'site',
    ['Нет файла llms.txt', 'Это короткая справка о сайте для ИИ-поиска; необязательна, но помогает.', 'Добавьте /llms.txt с описанием компании и главными страницами.'],
    ['No llms.txt file', 'A short guide to your site for AI search; optional but helpful.', 'Add /llms.txt with a company summary and key pages.'],
    ['Nav faila llms.txt', 'Īss ceļvedis par vietni MI meklēšanai; nav obligāts, bet palīdz.', 'Pievienojiet /llms.txt ar uzņēmuma aprakstu un galvenajām lapām.'], { v2: true }),
  'schema-missing': E('schema', 4, 2, 'site',
    ['Нет разметки для поиска', 'Google не получает чёткие данные о компании, товарах и отзывах, и вы теряете расширенные сниппеты.', 'Добавьте Organization/LocalBusiness и Product в JSON-LD.'],
    ['No search markup at all', 'Google gets no clear data about your company, products or reviews and you lose rich results.', 'Add Organization/LocalBusiness and Product as JSON-LD.'],
    ['Nav meklēšanas marķējuma', 'Google nesaņem skaidrus datus par uzņēmumu, precēm un atsauksmēm, un jūs zaudējat paplašinātos rezultātus.', 'Pievienojiet Organization/LocalBusiness un Product kā JSON-LD.'], { v2: true }),
  'schema-organization-missing': E('schema', 2, 2, 'site',
    ['Нет данных о компании в разметке', 'Google хуже связывает сайт с вашим бизнесом и картой.', 'Добавьте Organization или LocalBusiness: название, адрес, телефон, логотип.'],
    ['No company data in the markup', 'Google links the site to your business and map less well.', 'Add Organization or LocalBusiness: name, address, phone, logo.'],
    ['Marķējumā nav uzņēmuma datu', 'Google sliktāk sasaista vietni ar jūsu uzņēmumu un karti.', 'Pievienojiet Organization vai LocalBusiness: nosaukums, adrese, tālrunis, logotips.'], { v2: true }),
  'soft-404': E('visibility', 3, 3, 'site',
    ['Несуществующие адреса отвечают «ОК»', 'Google может индексировать пустые страницы и считать сайт низкого качества.', 'Настройте код 404 для несуществующих страниц.'],
    ['Missing pages answer “OK”', 'Google may index empty pages and see the site as low quality.', 'Return a real 404 for non-existent pages.'],
    ['Neesošas lapas atbild “OK”', 'Google var indeksēt tukšas lapas un uzskatīt vietni par zemas kvalitātes.', 'Iestatiet 404 kodu neesošām lapām.'], { v2: true }),
};

export type Band = 'bad' | 'fair' | 'good' | 'great';
export type CheckRow = { code: string; category: CategoryId; severity: SeoFinding['severity']; impact: number; effort: number; reach: number; priority: number; group: 'now' | 'soon' | 'later'; count: number; urls: string[]; evidence: string; evidenceParams?: SeoFinding['params'] };
export type Report = {
  score: number; band: Band; preliminary: boolean; capped: boolean;
  categories: Array<{ id: CategoryId; weight: number; score: number | null; issues: number }>;
  checks: CheckRow[]; actions: CheckRow[];
};
const SEV = { critical: 1, warning: 0.5, info: 0.15 } as const;
const SEV_ORDER = { critical: 0, warning: 1, info: 2 } as const;

export const bandOf = (score: number): Band => score >= 90 ? 'great' : score >= 75 ? 'good' : score >= 50 ? 'fair' : 'bad';

export function isV2(result: SeoAuditResult) { return result.pages.some(page => typeof page.wordCount === 'number'); }

/** Score a stored audit. Checks that need data an old result does not carry are left out instead of counted as passed. */
export function buildReport(result: SeoAuditResult): Report {
  const v2 = isV2(result);
  const html = result.pages.filter(page => page.status === 200);
  const importance = (page: SeoPage) => page.url === result.pages[0]?.url ? 3 : page.depth === 1 ? 2 : 1;
  const byUrl = new Map(result.pages.map(page => [page.url, page]));
  const totalImportance = html.reduce((sum, page) => sum + importance(page), 0) || 1;
  const groups = new Map<string, SeoFinding[]>();
  for (const finding of result.findings) groups.set(finding.code, [...(groups.get(finding.code) ?? []), finding]);

  const checks: CheckRow[] = [];
  for (const [code, list] of groups) {
    const entry = CATALOG[code];
    const category: CategoryId = entry?.category ?? 'content';
    const urls = [...new Set(list.map(item => item.url))];
    const siteScope = entry?.scope === 'site';
    const affected = siteScope ? 1 : urls.reduce((sum, url) => sum + (byUrl.has(url) ? importance(byUrl.get(url)!) : 1), 0) / totalImportance;
    const reach = Math.min(1, affected);
    const severity = list.map(item => item.severity).sort((a, b) => SEV_ORDER[a] - SEV_ORDER[b])[0];
    const impact = entry?.impact ?? 2, effort = entry?.effort ?? 2;
    const priority = impact * Math.max(0.1, reach) / effort * (severity === 'critical' ? 1.5 : 1);
    const group: CheckRow['group'] = severity === 'critical' || impact >= 4 ? 'now' : impact >= 3 ? 'soon' : 'later';
    checks.push({ code, category, severity, impact, effort, reach, priority, group, count: urls.length, urls: urls.slice(0, 50), evidence: list[0]?.evidence ?? '', ...(list[0]?.params ? { evidenceParams: list[0].params } : {}) });
  }
  checks.sort((a, b) => b.priority - a.priority);

  const applicable = Object.entries(CATALOG).filter(([, entry]) => entry.weight !== 0 && (!entry.v2 || v2));
  const multilingual = result.pages.some(page => page.hreflangCount > 0);
  const categories = (Object.keys(CATEGORY_WEIGHTS) as CategoryId[]).map(id => {
    const inCategory = applicable.filter(([, entry]) => entry.category === id);
    const issues = checks.filter(check => check.category === id).length;
    // Languages only count for multilingual sites (or when a language problem was actually found).
    if (!inCategory.length || (id === 'languages' && !multilingual && !checks.some(check => check.code.startsWith('hreflang')))) return { id, weight: CATEGORY_WEIGHTS[id], score: null, issues };
    const weightSum = inCategory.reduce((sum, [, entry]) => sum + entry.impact, 0);
    const lost = checks.filter(check => check.category === id && CATALOG[check.code]?.weight !== 0 && (!CATALOG[check.code]?.v2 || v2)).reduce((sum, check) => sum + check.impact * SEV[check.severity] * Math.min(1, Math.sqrt(check.reach) * 1.15), 0);
    return { id, weight: CATEGORY_WEIGHTS[id], score: Math.max(0, Math.round(100 * (1 - lost / weightSum))), issues };
  });
  const scored = categories.filter(category => category.score !== null);
  const weights = scored.reduce((sum, category) => sum + category.weight, 0) || 1;
  let score = Math.round(scored.reduce((sum, category) => sum + category.weight * (category.score as number), 0) / weights);
  const home = result.pages[0];
  const homeBroken = Boolean(home && (home.status >= 400 || home.noindex)) || checks.some(check => check.code === 'robots-unavailable');
  const capped = homeBroken && score > 25;
  if (capped) score = 25;
  const preliminary = result.coverage.crawled < 5 || !result.coverage.complete && result.coverage.crawled < result.coverage.limit * 0.3;
  const actions = checks.filter(check => CATALOG[check.code]?.weight !== 0 && check.effort <= 2).sort((a, b) => (a.severity === 'critical' ? -1 : 0) - (b.severity === 'critical' ? -1 : 0) || b.priority - a.priority).slice(0, 3);
  return { score, band: bandOf(score), preliminary, capped, categories, checks, actions };
}

export function entryText(code: string, locale: Locale): { title: string; why: string; how: string } {
  const entry = CATALOG[code];
  if (!entry) return { title: code, why: '', how: '' };
  const [title, why, how] = entry[locale];
  return { title, why, how };
}

export function reportCsv(result: SeoAuditResult, locale: Locale) {
  const quote = (value: string | number) => `"${String(value).replace(/"/gu, '""')}"`;
  const header = ['category', 'severity', 'problem', 'url', 'how_to_fix'];
  const rows = result.findings.map(item => { const entry = CATALOG[item.code]; const text = entryText(item.code, locale); return [entry ? CATEGORY_LABELS[entry.category][locale] : '', item.severity, text.title, item.url, text.how].map(quote).join(','); });
  return [header.join(','), ...rows].join('\n');
}

/** What changed between two scored runs of the same site, by finding code. */
export type ReportDiff = { scoreDelta: number; newIssues: string[]; fixedIssues: string[]; unchanged: number };
const SEV_RANK: Record<SeoFinding['severity'], number> = { critical: 0, warning: 1, info: 2 };
const bySeverity = (checks: CheckRow[]) => (a: string, b: string) => (SEV_RANK[checks.find(c => c.code === a)?.severity ?? 'info'] - SEV_RANK[checks.find(c => c.code === b)?.severity ?? 'info']) || a.localeCompare(b);

/** Diff of finding codes: new = in `current` only, fixed = in `previous` only. Ordered most severe first, then by code. Pure. */
export function diffReports(previous: Report, current: Report): ReportDiff {
  const before = new Set(previous.checks.map(check => check.code)), after = new Set(current.checks.map(check => check.code));
  return {
    scoreDelta: current.score - previous.score,
    newIssues: [...after].filter(code => !before.has(code)).sort(bySeverity(current.checks)),
    fixedIssues: [...before].filter(code => !after.has(code)).sort(bySeverity(previous.checks)),
    unchanged: [...after].filter(code => before.has(code)).length,
  };
}

export type HistoryPoint = { id: string; createdAt: string; score: number };
/** Last `max` points of one site's history in time order (older first). Duplicates by id are dropped. */
export function lastHistoryPoints(points: HistoryPoint[], max = 10): HistoryPoint[] {
  const unique = [...new Map(points.map(point => [point.id, point])).values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return unique.slice(-max);
}

/** Coordinates for a sparkline in a width x height box (score 0..100, higher = up). One point sits in the middle. */
export function sparklinePoints(scores: number[], width: number, height: number, pad = 4): Array<{ x: number; y: number }> {
  const step = scores.length > 1 ? (width - pad * 2) / (scores.length - 1) : 0;
  return scores.map((score, index) => ({ x: Math.round((scores.length > 1 ? pad + step * index : width / 2) * 10) / 10, y: Math.round((pad + (height - pad * 2) * (1 - Math.min(100, Math.max(0, score)) / 100)) * 10) / 10 }));
}

const SUMMARY: Record<Locale, { title: string; score: string; of: string; pages: string; top: string; changed: string; fixed: string; added: string; nothing: string; none: string; critical: string }> = {
  ru: { title: 'SEO-отчёт', score: 'Балл', of: 'из 100', pages: 'Проверено страниц', top: 'Главное сделать', changed: 'С прошлой проверки', fixed: 'Исправлено', added: 'Появилось', nothing: 'без изменений', none: 'Срочных действий нет.', critical: 'Критичных замечаний' },
  en: { title: 'SEO report', score: 'Score', of: 'out of 100', pages: 'Pages checked', top: 'Do first', changed: 'Since the last check', fixed: 'Fixed', added: 'New', nothing: 'no change', none: 'No urgent actions.', critical: 'Critical issues' },
  lv: { title: 'SEO pārskats', score: 'Vērtējums', of: 'no 100', pages: 'Pārbaudītas lapas', top: 'Darīt vispirms', changed: 'Kopš pēdējās pārbaudes', fixed: 'Labots', added: 'Jauns', nothing: 'bez izmaiņām', none: 'Steidzamu darbību nav.', critical: 'Kritiskas piezīmes' },
};

/** Plain-text summary for sharing (messenger, email). No URLs of internal pages, no markup. */
export function shareSummary(input: { host: string; report: Report; pagesChecked: number; locale: Locale; diff?: ReportDiff | null; date?: Date }): string {
  const { host, report, pagesChecked, locale, diff } = input;
  const s = SUMMARY[locale];
  const lines = [`${s.title}: ${host}${input.date ? ` (${input.date.toISOString().slice(0, 10)})` : ''}`, `${s.score}: ${report.score} ${s.of}`, `${s.pages}: ${pagesChecked}`, `${s.critical}: ${report.checks.filter(check => check.severity === 'critical').length}`];
  if (diff) {
    lines.push('', `${s.changed}: ${diff.scoreDelta === 0 ? s.nothing : `${diff.scoreDelta > 0 ? '+' : ''}${diff.scoreDelta}`}`);
    if (diff.fixedIssues.length) lines.push(`${s.fixed}: ${diff.fixedIssues.slice(0, 5).map(code => entryText(code, locale).title).join('; ')}${diff.fixedIssues.length > 5 ? ` (+${diff.fixedIssues.length - 5})` : ''}`);
    if (diff.newIssues.length) lines.push(`${s.added}: ${diff.newIssues.slice(0, 5).map(code => entryText(code, locale).title).join('; ')}${diff.newIssues.length > 5 ? ` (+${diff.newIssues.length - 5})` : ''}`);
  }
  lines.push('', `${s.top}:`);
  if (report.actions.length) report.actions.forEach((check, index) => lines.push(`${index + 1}. ${entryText(check.code, locale).title}`));
  else lines.push(s.none);
  return lines.join('\n');
}
