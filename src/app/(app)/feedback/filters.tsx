import type { Business } from "@/lib/db/schema";
import type { Filters } from "@/lib/feedback";
import { DateInput } from "@/components/ui/date-input";

const sel = "input min-h-[40px] w-full";

/** GET form: works without JS; the filters live in the address, so a link keeps them. */
export function FilterForm({ f, businesses }: { f: Filters; businesses: Business[] }) {
  return (
    <form method="get" action="/feedback" className="card mb-4 grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-[repeat(5,1fr)_auto]" aria-label="Фильтры отзывов">
      {businesses.length > 1 && (
        <label><span className="label">Бизнес</span>
          <select name="business" defaultValue={f.business} className={sel}>
            <option value="">Все</option><option value="polar">Polar</option><option value="homestory">HomeStory</option>
          </select>
        </label>
      )}
      <label><span className="label">Оценка</span>
        <select name="rating" defaultValue={f.rating} className={sel}>
          <option value="">Любая</option><option value="low">Плохие (1–3)</option><option value="high">Хорошие (4–5)</option>
          {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} из 5</option>)}
        </select>
      </label>
      <label><span className="label">Статус</span>
        <select name="status" defaultValue={f.status} className={sel}>
          <option value="">Любой</option><option value="new">Новые</option><option value="in_progress">В работе</option><option value="closed">Закрытые</option>
        </select>
      </label>
      <label><span className="label">Период</span>
        <select name="period" defaultValue={f.period === "custom" ? "30" : f.period} className={sel}>
          <option value="7">7 дней</option><option value="30">30 дней</option><option value="90">90 дней</option><option value="all">Всё время</option>
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label><span className="label">С</span><DateInput  name="from" defaultValue={f.from} className={sel} /></label>
        <label><span className="label">По</span><DateInput  name="to" defaultValue={f.to} className={sel} /></label>
      </div>
      <div className="col-span-2 flex items-end gap-2 sm:col-span-1">
        <button type="submit" className="btn-primary min-h-[40px] flex-1">Показать</button>
      </div>
    </form>
  );
}
