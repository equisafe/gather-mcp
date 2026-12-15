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

interface Person {
  readonly name: string;
  readonly active: boolean;
}

export class Directory {
  readonly #people = new Map<SpaceUserId, Person>();

  constructor(seed: Readonly<Record<string, string>> = {}) {
    for (const [id, name] of Object.entries(seed)) this.add(SpaceUserId.parse(id), name);
  }

  add(id: SpaceUserId, name: string, active = true): void {
    if (name.trim() !== '') this.#people.set(id, { name, active });
  }

  name(id: SpaceUserId): string | undefined {
    return this.#people.get(id)?.name;
  }

  label(id: SpaceUserId): string {
    return this.name(id) ?? id;
  }

  humanize(text: string): string {
    return text.replace(/<@([^>]+)>/g, (whole: string, id: string): string => {
      const parsed = SpaceUserId.safeParse(id);
      const name = parsed.success ? this.name(parsed.data) : undefined;
      return name === undefined ? whole : `@${name}`;
    });
  }

  find(name: string): SpaceUserId | undefined {
    const wanted = normalize(name);
    if (wanted === '') return undefined;
    const everyone = [...this.#people].map(([id, person]) => ({
      id,
      active: person.active,
      words: normalize(person.name).split(' '),
    }));
    return search(everyone.filter((person) => person.active), wanted) ?? search(everyone, wanted);
  }
}

interface Candidate {
  readonly id: SpaceUserId;
  readonly words: readonly string[];
}

function search(people: readonly Candidate[], wanted: string): SpaceUserId | undefined {
  const unique = (matches: readonly Candidate[]): SpaceUserId | undefined =>
    new Set(matches.map((match) => match.id)).size === 1 ? matches[0]?.id : undefined;
  return (
    unique(people.filter((person) => person.words.join(' ') === wanted)) ??
    unique(people.filter((person) => person.words[0] === wanted)) ??
    unique(people.filter((person) => person.words.some((word) => word === wanted))) ??
    unique(people.filter((person) => person.words.some((word) => word.startsWith(wanted))))
  );
}

const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
