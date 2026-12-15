import type { z } from 'zod';
import { SpaceUserId, type Json } from './schema.ts';

export function toJson(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  if (value instanceof Map)
    return Object.fromEntries([...value].map(([key, item]): [string, Json] => [String(key), toJson(item)]));
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]): [string, Json] => [key, toJson(item)]));
  return String(value);
}

export interface Parsed<T> {
  readonly items: readonly T[];
  readonly skipped: number;
}

export function parseModels<S extends z.ZodType>(
  models: Readonly<Record<string, readonly unknown[]>>,
  name: string,
  schema: S,
): Parsed<z.output<S>> {
  const items: z.output<S>[] = [];
  let skipped = 0;
  for (const model of models[name] ?? []) {
    const parsed = schema.safeParse(model);
    if (parsed.success) items.push(parsed.data);
    else skipped += 1;
  }
  return { items, skipped };
}

export function groupBy<T, K>(items: readonly T[], key: (item: T) => K): ReadonlyMap<K, readonly T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group === undefined) groups.set(k, [item]);
    else group.push(item);
  }
  return groups;
}

export class Directory {
  readonly #names = new Map<SpaceUserId, string>();

  constructor(seed: Readonly<Record<string, string>> = {}) {
    for (const [id, name] of Object.entries(seed)) this.#names.set(SpaceUserId.parse(id), name);
  }

  add(id: SpaceUserId, name: string): void {
    if (name.trim() !== '') this.#names.set(id, name);
  }

  name(id: SpaceUserId): string | undefined {
    return this.#names.get(id);
  }

  label(id: SpaceUserId): string {
    return this.#names.get(id) ?? id;
  }

  humanize(text: string): string {
    return text.replace(/<@([^>]+)>/g, (whole: string, id: string): string => {
      const parsed = SpaceUserId.safeParse(id);
      const name = parsed.success ? this.#names.get(parsed.data) : undefined;
      return name === undefined ? whole : `@${name}`;
    });
  }

  find(name: string): SpaceUserId | undefined {
    const wanted = name.trim().toLowerCase();
    for (const [id, known] of this.#names) if (known.toLowerCase() === wanted) return id;
    for (const [id, known] of this.#names) if (known.toLowerCase().split(' ')[0] === wanted) return id;
    return undefined;
  }

  entries(): readonly { readonly id: SpaceUserId; readonly name: string }[] {
    return [...this.#names].map(([id, name]) => ({ id, name }));
  }
}
