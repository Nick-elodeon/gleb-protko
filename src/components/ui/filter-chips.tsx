import clsx from "clsx";

/** Чипы-фильтры (период/бизнес/вид). От вкладок отличаются контуром и `rounded-full` (SPEC §6.3). */
export type ChipOption = { value: string; label: string; count?: number };
type Props = {
  options: ChipOption[];
  value: string;
  label: string;
  /** Режим кнопок (клиентский компонент). */
  onChange?: (value: string) => void;
  /** Режим ссылок (серверная страница): href для значения. */
  hrefFor?: (value: string) => string;
  className?: string;
};

export const chipClass = (selected: boolean) => clsx(
  "chip-btn inline-flex min-h-8 min-w-12 items-center justify-center gap-1.5 rounded-full border px-3 py-1 text-small font-medium transition-colors duration-fast",
  selected ? "border-ink bg-ink text-white" : "border-field-line bg-white text-ink hover:bg-stone",
);

export function FilterChips({ options, value, label, onChange, hrefFor, className }: Props) {
  return (
    <div role="group" aria-label={label} className={clsx("flex flex-wrap gap-2", className)}>
      {options.map((o) => {
        const selected = o.value === value;
        const body = <>{o.label}{o.count !== undefined && <span className="num text-micro opacity-80">{o.count}</span>}</>;
        return hrefFor
          ? <a key={o.value} href={hrefFor(o.value)} aria-current={selected ? "true" : undefined} className={chipClass(selected)}>{body}</a>
          : <button key={o.value} type="button" aria-pressed={selected} onClick={() => onChange?.(o.value)} className={chipClass(selected)}>{body}</button>;
      })}
    </div>
  );
}
