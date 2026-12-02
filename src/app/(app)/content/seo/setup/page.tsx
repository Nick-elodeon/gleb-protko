import Link from "next/link";
import { Pill } from "@/components/ui";
import { CheckAccess, ConnectSites, CopyText } from "@/components/seo/search";
import { searchPage, BIZ_LABEL } from "@/lib/search/page";
import { readSetup } from "@/lib/search/setup";
import { SA_ERROR_TEXT } from "@/lib/search/google-sa";
import { GSC_ERROR_TEXT, type GscErrorCode } from "@/lib/search/gsc-client";

export const dynamic = "force-dynamic";

const Step = ({ n, done, title, children }: { n: number; done: boolean | null; title: string; children: React.ReactNode }) => (
  <li className="card p-4 text-sm">
    <div className="mb-2 flex flex-wrap items-center gap-2"><span className="num font-bold">{n}.</span><h3 className="font-semibold">{title}</h3>{done === true ? <Pill tone="ok">готово</Pill> : done === false ? <Pill tone="warn">нужно сделать</Pill> : null}</div>
    {children}
  </li>
);

export default async function Setup({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  const sp = await searchParams;
  const { s, business, owner } = await searchPage(sp.biz);
  const st = await readSetup(s.businesses);
  if (!owner) return (
    <div className="card p-6 text-sm">
      <h2 className="mb-2 text-lg font-semibold">Подключение Google делает владелец</h2>
      <p className="text-ink-2">{st.sa.ok ? "Сервисный аккаунт подключён." : "Google пока не подключён."} Позиции и спрос появятся после подключения.</p>
    </div>
  );
  const sitesBy = (b: string) => st.sites.filter((x) => x.business === b && x.status !== "paused");
  return (
    <div>
      <div className="card mb-4 p-4 text-sm">
        <h2 className="mb-1 text-lg font-semibold">Подключение Google: 15 минут, бесплатно</h2>
        <p className="text-ink-2">Панель будет только читать: позиции сайта, спрос на запросы. Ничего не меняет.</p>
        <p className="text-ink-2">Карта и платёжный аккаунт не нужны. Ключ кладёт на сервер исполнитель, не в чат.</p>
      </div>
      <ol className="grid gap-3">
        {/* lint-copy-off: пошаговая инструкция настройщика Google Cloud (названия кнопок консоли как в интерфейсе Google) */}
        <Step n={1} done={st.sa.ok ? true : null} title="Проект в Google Cloud">
          <ol className="list-decimal space-y-1 pl-5 text-ink-2">
            <li>Откройте <a className="underline" href="https://console.cloud.google.com" target="_blank" rel="noopener noreferrer">console.cloud.google.com</a> рабочим Google-аккаунтом (не личным).</li>
            <li>Вверху слева: выбор проекта → <b>New project</b>. Название, например, <code>gleb-protko-seo</code>. Organization: как есть или «No organization». <b>Create</b>.</li>
            <li>Проверьте, что вверху выбран этот проект. Оплату и пробный период включать не нужно.</li>
          </ol>
        </Step>
        <Step n={2} done={null} title="Включить три API">
          <p className="mb-1 text-ink-2">Меню ☰ → <b>APIs &amp; Services</b> → <b>Library</b>. Найдите и нажмите <b>Enable</b> у каждого:</p>
          <ul className="list-disc space-y-1 pl-5 text-ink-2">
            <li><b>Google Search Console API</b> — позиции и запросы сайта.</li>
            <li><b>Google Analytics Data API</b> — на будущее (посетители из поиска); можно включить сразу.</li>
            <li><b>Google Ads API</b> — спрос на запросы (Keyword Planner).</li>
          </ul>
        </Step>
        <Step n={3} done={st.sa.ok ? true : st.sa.configured ? false : null} title="Сервисный аккаунт">
          <ol className="list-decimal space-y-1 pl-5 text-ink-2">
            <li>Меню ☰ → <b>IAM &amp; Admin</b> → <b>Service Accounts</b> → <b>Create service account</b>.</li>
            <li>Name: <code>gp-seo-reader</code>. <b>Create and continue</b>. Роли в проекте не выбирайте: <b>Continue</b> → <b>Done</b>.</li>
            <li>Появится адрес вида <code>gp-seo-reader@&lt;проект&gt;.iam.gserviceaccount.com</code>. Он не секретный: его вы добавите в Search Console и Google Ads.</li>
          </ol>
          {st.sa.email && <p className="mt-2 flex flex-wrap items-center gap-2">Адрес вашего аккаунта: <code className="break-all">{st.sa.email}</code><CopyText text={st.sa.email} /></p>}
        </Step>
        <Step n={4} done={st.sa.configured ? st.sa.ok : false} title="Ключ (секретный файл) → на сервер">
          <ol className="list-decimal space-y-1 pl-5 text-ink-2">
            <li>Нажмите на аккаунт → вкладка <b>Keys</b> → <b>Add key</b> → <b>Create new key</b> → <b>JSON</b> → <b>Create</b>. Скачается файл.</li>
            <li><b>Не присылайте его в чат и никуда не загружайте</b>: это пароль. Передайте исполнителю так же, как пароль от сервера.</li>
            <li>Исполнитель кладёт файл на сервер (AWS Lightsail) в папку <code>/opt/gleb-protko/secrets/google-sa.json</code>, права только на чтение приложению, и вписывает путь в файл настроек сервера (см. «Для настройщика» ниже), затем перезапускает панель.</li>
            <li>После этого удалите файл со своего компьютера.</li>
            <li>Ошибка «Service account key creation is disabled»: аккаунт в организации Google Workspace с запретом ключей. Создайте проект под обычным @gmail.com или попросите админа снять запрет для проекта.</li>
          </ol>
          {st.sa.configured && !st.sa.ok && st.sa.error && <p role="alert" className="mt-2 text-bad-text">{SA_ERROR_TEXT[st.sa.error]}</p>}
        </Step>
        <Step n={5} done={st.sites.some((x) => x.status === "active") ? true : null} title="Доступ к сайтам в Search Console (только чтение)">
          <ol className="list-decimal space-y-1 pl-5 text-ink-2">
            <li>Откройте <a className="underline" href="https://search.google.com/search-console" target="_blank" rel="noopener noreferrer">Search Console</a> и выберите сайт.</li>
            <li><b>Настройки</b> → <b>Пользователи и разрешения</b> → <b>Добавить пользователя</b>.</li>
            <li>Вставьте адрес сервисного аккаунта (шаг 3). Разрешение: <b>Ограниченный</b>.</li>
            <li>HomeStory: сайт бренда. Polar Recovery Club: только если у Polar есть свой сайт в Search Console.</li>
            <li>Если сайта ещё нет в Search Console: добавьте его там и подтвердите владение файлом или мета-тегом.</li>
          </ol>
          <div className="mt-3 grid gap-3">{s.businesses.map((b) => (
            <div key={b} className="rounded border border-line p-3">
              <div className="font-semibold">{BIZ_LABEL[b]}</div>
              {sitesBy(b).length ? <ul className="mt-1">{sitesBy(b).map((x) => <li key={x.property} className="flex flex-wrap items-center gap-2"><span className="break-all">{x.property}</span>{x.status === "error" ? <Pill tone="bad">нет доступа</Pill> : <Pill tone="ok">подключён</Pill>}<span className="text-xs text-muted">{x.lastDataDate ? `данные по ${x.lastDataDate}` : "данные загружаются"}{x.backfillDone ? "" : ", история догружается"}</span>{x.errorCode && <span className="text-xs text-bad-text">{GSC_ERROR_TEXT[x.errorCode as GscErrorCode] ?? x.errorCode}</span>}</li>)}</ul> : <p className="text-muted">Сайт не подключён.</p>}
              {st.sa.ok && <ConnectSites business={b} label={BIZ_LABEL[b]} />}
            </div>))}</div>
        </Step>
        <Step n={6} done={st.plannerAccess !== "none" ? true : null} title="Спрос на запросы: Google Ads (только чтение)">
          <ol className="list-decimal space-y-1 pl-5 text-ink-2">
            <li>Если кабинет Google Ads уже подключён в панели («Реклама → Google»), спрос берётся через него, этот шаг можно пропустить.</li>
            <li>Иначе: Google Ads → <b>Администрирование</b> → <b>Доступ и безопасность</b> → <b>＋</b>, вставьте адрес сервисного аккаунта, роль <b>Только чтение</b>.</li>
            <li>Если кабинет под управляющим аккаунтом (MCC), добавьте адрес и туда, и сообщите исполнителю номер управляющего аккаунта.</li>
            <li>Уровень доступа: в консоли Google Cloud → <b>Google Ads API</b> подайте заявку на уровень <b>Explorer</b> (обычно одобряют автоматически). На уровне Test боевые аккаунты недоступны.</li>
            <li>Ключ разработчика Google Ads не обязателен: с 09.09.2026 уровень доступа привязан к Cloud-проекту. Если он у вас есть, передайте исполнителю как пароль.</li>
            <li>Номер аккаунта Google Ads (10 цифр, вверху справа в кабинете) сообщите исполнителю: он не секретный.</li>
          </ol>
          <p className="mt-2">Сейчас: {st.plannerAccess === "panel" ? "через кабинет в панели" : st.plannerAccess === "service_account" ? "через сервисный аккаунт" : "не подключено"}. Сегодня запросов: {st.caps.usedGoogle} из {st.caps.google}.</p>
        </Step>
        <Step n={7} done={st.bing ? true : null} title="Bing (по желанию)">
          <p className="text-ink-2">Bing Webmaster Tools → Settings → API access → ключ. Даёт второе, отдельное число показов. Можно пропустить.</p>
        </Step>
        {/* lint-copy-on */}
      </ol>
      <section className="card mt-4 p-4 text-sm" aria-label="Проверка">
        <h3 className="mb-2 font-semibold">Проверить, что всё работает</h3>
        <CheckAccess />
      </section>
      {/* lint-copy-off: раздел «Для настройщика» — имена переменных окружения на сервере */}
      <details className="card mt-4 p-4 text-sm">
        <summary className="cursor-pointer font-semibold">Для настройщика</summary>
        <p className="mt-2 text-ink-2">Сервер: AWS Lightsail, Docker Compose в <code>/opt/gleb-protko</code>. Значения — в файле настроек сервера <code>.env</code> (его заполняет владелец/исполнитель, не в репозитории).</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-ink-2">
          <li><code>mkdir -p /opt/gleb-protko/secrets</code>, положить ключ в <code>/opt/gleb-protko/secrets/google-sa.json</code>, затем <code>chown 1001:1001</code> и <code>chmod 400</code> на файл (в контейнере приложение работает от пользователя 1001). Папка подключена в web и worker только на чтение как <code>/run/secrets/gp</code>.</li>
          <li><code>GOOGLE_SERVICE_ACCOUNT_FILE=/run/secrets/gp/google-sa.json</code> — обязательно для Search Console.</li>
          <li><code>GOOGLE_ADS_CUSTOMER_ID=1234567890</code> — аккаунт Google Ads, куда добавлен сервисный аккаунт (нужно, только если кабинет не подключён в панели).</li>
          <li><code>GOOGLE_ADS_LOGIN_CUSTOMER_ID</code> — управляющий аккаунт (MCC), если есть. <code>GOOGLE_ADS_DEVELOPER_TOKEN</code> — по желанию.</li>
          <li><code>KEYWORD_GOOGLE_DAILY_OPS</code> (по умолчанию 300) и <code>KEYWORD_BING_DAILY_OPS</code> (200) — дневные пределы запросов.</li>
          <li><code>BING_WEBMASTER_API_KEY</code> — по желанию.</li>
          <li><code>docker compose up -d web worker</code> — перечитать настройки. Затем кнопка «Проверить доступ» выше.</li>
          <li>Выключатель раздела: флаг <code>content.seo_search</code> в настройках функций.</li>
        </ol>
      </details>
      {/* lint-copy-on */}
      <p className="mt-4 text-xs text-muted"><Link className="underline" href={`/content/seo/positions?biz=${business}`}>Перейти к позициям</Link></p>
    </div>
  );
}
