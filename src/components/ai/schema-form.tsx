"use client";
/**
 * Form from the JSON schema of an agent's output (zod → `z.toJSONSchema`). Supports what agents use: objects, strings
 * (enum → select, long → textarea), numbers, booleans, arrays of primitives (one per line), arrays of objects
 * (repeatable groups), nullable values. Labels: `title` → `description` → the key.
 */
import { useId } from "react";
import clsx from "clsx";

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: (string | number)[];
  anyOf?: JsonSchema[];
  title?: string;
  description?: string;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  /** Words for enum values (`.meta({"x-labels": {gte: "не меньше"}})`). */
  "x-labels"?: Record<string, string>;
  /** Key order (jsonb loses it). */
  "x-order"?: string[];
};

/** Properties in the declared order. */
function propsOf(s: JsonSchema): [string, JsonSchema][] {
  const p = s.properties ?? {};
  const order = s["x-order"] ?? Object.keys(p);
  return [...order.filter((k) => k in p), ...Object.keys(p).filter((k) => !order.includes(k))].map((k) => [k, p[k]]);
}

type Val = unknown;
export type FieldErrors = Record<string, string>;

/** Collapse `anyOf: [X, {type: "null"}]` and `type: [X, "null"]` into X + nullable. */
export function baseOf(s: JsonSchema): { s: JsonSchema; nullable: boolean } {
  if (s.anyOf?.length) {
    const non = s.anyOf.filter((x) => x.type !== "null");
    return { s: { ...non[0], title: s.title ?? non[0]?.title, description: s.description ?? non[0]?.description }, nullable: non.length < s.anyOf.length };
  }
  if (Array.isArray(s.type)) {
    const non = s.type.filter((t) => t !== "null");
    return { s: { ...s, type: non[0] }, nullable: non.length < s.type.length };
  }
  return { s, nullable: false };
}

const humanize = (k: string) => k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const labelOf = (s: JsonSchema, key: string) => s.title ?? s.description ?? humanize(key);

/** Empty value for a schema (used for «+ Добавить»). */
export function emptyOf(schema: JsonSchema): Val {
  const { s, nullable } = baseOf(schema);
  if (s.default !== undefined) return s.default;
  if (s.enum?.length) return nullable ? null : s.enum[0];
  switch (s.type) {
    case "object": return Object.fromEntries(propsOf(s).map(([k, p]) => [k, emptyOf(p)]));
    case "array": return [];
    case "number": case "integer": return nullable ? null : undefined;
    case "boolean": return false;
    default: return nullable ? null : "";
  }
}

/** Fill missing keys of `v` from the schema (prefill may be partial). */
export function normalize(schema: JsonSchema, v: Val): Val {
  const { s } = baseOf(schema);
  if (s.type === "object") {
    const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, Val>;
    return Object.fromEntries(propsOf(s).map(([k, p]) => [k, k in o ? normalize(p, o[k]) : emptyOf(p)]));
  }
  if (s.type === "array" && s.items && baseOf(s.items).s.type === "object") return (Array.isArray(v) ? v : []).map((x) => normalize(s.items!, x));
  return v === undefined ? emptyOf(schema) : v;
}

export function SchemaForm({ schema, value, onChange, errors = {}, disabled }: {
  schema: JsonSchema; value: Val; onChange: (v: Val) => void; errors?: FieldErrors; disabled?: boolean;
}) {
  return <Field schema={schema} name="" path="" value={value} onChange={onChange} errors={errors} disabled={disabled} required top />;
}

function Field({ schema, name, path, value, onChange, errors, disabled, required, top }: {
  schema: JsonSchema; name: string; path: string; value: Val; onChange: (v: Val) => void; errors: FieldErrors; disabled?: boolean; required?: boolean; top?: boolean;
}) {
  const id = useId();
  const { s, nullable } = baseOf(schema);
  const label = labelOf(schema, name);
  const err = errors[path];
  const hint = schema.title && schema.description && schema.description !== schema.title ? schema.description : null;
  const lab = !top && (
    <label htmlFor={id} className="label">
      {label}{required && !nullable ? <span aria-hidden className="text-bad-text"> *</span> : null}
    </label>
  );
  const errLine = err ? <p role="alert" className="mt-1 text-[13px] text-bad-text">{err}</p> : null;
  const hintLine = hint ? <p className="mt-1 text-caption text-muted">{hint}</p> : null;

  if (s.type === "object") {
    const props = propsOf(s);
    const obj = (value && typeof value === "object" ? value : {}) as Record<string, Val>;
    const body = props.map(([k, p]) => (
      <Field key={k} schema={p} name={k} path={path ? `${path}.${k}` : k} value={obj[k]} errors={errors} disabled={disabled}
        required={(s.required ?? []).includes(k)} onChange={(v) => onChange({ ...obj, [k]: v })} />
    ));
    return top ? <div className="space-y-4">{body}{errLine}</div> : (
      <fieldset className="space-y-3 rounded-[10px] border border-line p-3">
        <legend className="px-1 text-[13px] font-semibold text-muted">{label}</legend>{body}{errLine}
      </fieldset>
    );
  }

  if (s.type === "array") {
    const arr = Array.isArray(value) ? value : [];
    const item = s.items ?? { type: "string" };
    const ib = baseOf(item).s;
    if (ib.type === "object") {
      const max = s.maxItems ?? 20;
      return (
        <div className="space-y-2" role="group" aria-label={label}>
          <p className="label">{label}{required ? <span aria-hidden className="text-bad-text"> *</span> : null}</p>
          {arr.map((x, i) => (
            <div key={i} className="relative rounded-[10px] border border-line bg-surface-sunken/40 p-3">
              <div className="mb-2 flex items-center justify-between text-[13px] text-muted">
                <span>{item.title ?? "Пункт"} {i + 1}</span>
                {!disabled && arr.length > (s.minItems ?? 0) && (
                  <button type="button" className="btn-quiet min-h-[36px]" onClick={() => onChange(arr.filter((_, j) => j !== i))}>Удалить</button>
                )}
              </div>
              <Field schema={{ ...item, title: undefined, description: undefined }} name="" path={`${path}.${i}`} value={x} errors={errors} disabled={disabled}
                onChange={(v) => onChange(arr.map((y, j) => (j === i ? v : y)))} top />
            </div>
          ))}
          {!disabled && arr.length < max && (
            <button type="button" className="btn-ghost" onClick={() => onChange([...arr, emptyOf(item)])}>+ Добавить</button>
          )}
          {hintLine}{errLine}
        </div>
      );
    }
    const text = arr.map(String).join("\n");
    return (
      <div>
        {lab}
        <textarea id={id} className={clsx("input min-h-[88px]", err && "border-bad")} disabled={disabled} value={text}
          aria-describedby={`${id}-h`} aria-invalid={!!err}
          onChange={(e) => {
            const lines = e.target.value.split("\n");
            onChange(ib.type === "number" || ib.type === "integer" ? lines.filter((l) => l.trim()).map(Number) : lines);
          }}
          onBlur={() => onChange(arr.map(String).map((l) => l.trim()).filter(Boolean).map((l) => (ib.type === "number" || ib.type === "integer" ? Number(l) : l)))} />
        <p id={`${id}-h`} className="mt-1 text-caption text-muted">По одному пункту на строку{s.maxItems ? `, не больше ${s.maxItems}` : ""}.</p>
        {hintLine}{errLine}
      </div>
    );
  }

  if (s.enum?.length) {
    return (
      <div>
        {lab}
        <select id={id} className={clsx("input", err && "border-bad")} disabled={disabled} value={value == null ? "" : String(value)} aria-invalid={!!err}
          onChange={(e) => onChange(e.target.value === "" ? null : typeof s.enum![0] === "number" ? Number(e.target.value) : e.target.value)}>
          {(nullable || value == null) && <option value="">—</option>}
          {s.enum.map((o) => <option key={String(o)} value={String(o)}>{s["x-labels"]?.[String(o)] ?? String(o)}</option>)}
        </select>
        {hintLine}{errLine}
      </div>
    );
  }

  if (s.type === "boolean") {
    return (
      <div>
        <label className="flex min-h-[44px] items-center gap-2 text-[15px]">
          <input id={id} type="checkbox" disabled={disabled} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          {label}
        </label>
        {hintLine}{errLine}
      </div>
    );
  }

  if (s.type === "number" || s.type === "integer") {
    return (
      <div>
        {lab}
        <input id={id} type="number" inputMode={s.type === "integer" ? "numeric" : "decimal"} step={s.type === "integer" ? 1 : "any"}
          className={clsx("input max-w-[220px]", err && "border-bad")} disabled={disabled} aria-invalid={!!err}
          value={value == null || Number.isNaN(value) ? "" : String(value)}
          onChange={(e) => onChange(e.target.value === "" ? (nullable ? null : undefined) : Number(e.target.value))} />
        {hintLine}{errLine}
      </div>
    );
  }

  const long = !s.maxLength || s.maxLength > 160;
  return (
    <div>
      {lab}
      {long ? (
        <textarea id={id} className={clsx("input min-h-[72px]", err && "border-bad")} disabled={disabled} aria-invalid={!!err} maxLength={s.maxLength}
          value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" && nullable ? null : e.target.value)} />
      ) : (
        <input id={id} className={clsx("input", err && "border-bad")} disabled={disabled} aria-invalid={!!err} maxLength={s.maxLength}
          value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" && nullable ? null : e.target.value)} />
      )}
      {hintLine}{errLine}
    </div>
  );
}
