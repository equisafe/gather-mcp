import { decode, ExtensionCodec } from '@msgpack/msgpack';
import type { z } from 'zod';
import { FirebaseToken, SpaceId, type Query } from './schema.ts';

const FIREBASE_TOKEN_URL = 'https://securetoken.googleapis.com/v1/token';
const API_ROOT = 'https://api.v2.gather.town/api/v2/spaces';
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const RATE_LIMIT_RETRY_DELAY_MS = 2_000;
const DATE_EXTENSION = 1;
const NULL_EXTENSION = 4;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const codec = new ExtensionCodec();
codec.register({
  type: DATE_EXTENSION,
  encode: (): null => null,
  decode: (data: Uint8Array): Date => {
    const millis: unknown = decode(data);
    if (typeof millis !== 'number' && typeof millis !== 'bigint') throw new TypeError('Unreadable Gather date');
    return new Date(Number(millis));
  },
});
codec.register({ type: NULL_EXTENSION, encode: (): null => null, decode: (): null => null });

export const decodeMsgpack = (bytes: Uint8Array): unknown => decode(bytes, { extensionCodec: codec });

export type HttpMethod = 'GET' | 'POST' | 'DELETE';

export type GatherErrorKind = 'auth' | 'http' | 'network' | 'decode';

export class GatherError extends Error {
  override readonly name = 'GatherError';
  readonly kind: GatherErrorKind;
  readonly status: number | null;
  readonly body: unknown;

  constructor(
    kind: GatherErrorKind,
    message: string,
    details: { readonly status?: number; readonly body?: unknown; readonly cause?: unknown } = {},
  ) {
    super(message, { cause: details.cause });
    this.kind = kind;
    this.status = details.status ?? null;
    this.body = details.body;
  }
}

export interface RequestOptions {
  readonly query?: Query;
  readonly body?: Readonly<Record<string, unknown>> | FormData;
}

export interface GatherClientOptions {
  readonly refreshToken: string;
  readonly firebaseApiKey: string;
  readonly spaceId: string;
}

interface AccessToken {
  readonly value: string;
  readonly expiresAt: number;
  readonly userId: string | null;
}

export function parseSpaceId(raw: string): SpaceId {
  const match = UUID.exec(raw);
  if (match === null)
    throw new Error(`Invalid GATHER_SPACE_ID: ${raw} (expected the space UUID shown in the app.v2.gather.town URL)`);
  return SpaceId.parse(match[0].toLowerCase());
}

export class GatherClient {
  readonly spaceId: SpaceId;
  readonly #firebaseApiKey: string;
  #refreshToken: string;
  #token: AccessToken | null = null;
  #refreshing: Promise<AccessToken> | null = null;

  constructor(options: GatherClientOptions) {
    this.#refreshToken = options.refreshToken;
    this.#firebaseApiKey = options.firebaseApiKey;
    this.spaceId = parseSpaceId(options.spaceId);
  }

  get accountId(): string | null {
    return this.#token?.userId ?? null;
  }

  async credentials(): Promise<{ readonly jwt: string; readonly authUserId: string }> {
    const token = await this.#accessToken();
    if (token.userId === null) throw new GatherError('auth', 'Firebase did not return the account id of the refresh token');
    return { jwt: token.value, authUserId: token.userId };
  }

  async request<S extends z.ZodType>(
    method: HttpMethod,
    path: readonly string[],
    schema: S,
    options: RequestOptions = {},
  ): Promise<z.output<S>> {
    const route = `${method} /${path.join('/')}`;
    let response = await this.#send(method, path, options);
    if (response.status === 401) {
      this.#token = null;
      response = await this.#send(method, path, options);
    } else if (response.status === 429 && method === 'GET') {
      await Bun.sleep(RATE_LIMIT_RETRY_DELAY_MS);
      response = await this.#send(method, path, options);
    }
    const body = await readBody(response);
    if (response.status === 401 || response.status === 403)
      throw new GatherError('auth', `Gather ${route}: access denied (HTTP ${response.status})`, {
        status: response.status,
        body,
      });
    if (!response.ok)
      throw new GatherError('http', `Gather ${route}: HTTP ${response.status}`, { status: response.status, body });
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      throw new GatherError('decode', `Gather ${route}: unexpected response`, {
        status: response.status,
        body,
        cause: parsed.error,
      });
    return parsed.data;
  }

  async #send(method: HttpMethod, path: readonly string[], { query, body }: RequestOptions): Promise<Response> {
    const url = new URL([API_ROOT, this.spaceId, ...path.map(encodeURIComponent)].join('/'));
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined) url.searchParams.set(key, String(value));
    const token = await this.#accessToken();
    const headers = new Headers({ Authorization: `Bearer ${token.value}` });
    let payload: string | FormData | null = null;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      payload = JSON.stringify(body);
    }
    try {
      return await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (cause) {
      throw new GatherError('network', `Gather ${method} /${path.join('/')} unreachable`, { cause });
    }
  }

  #accessToken(): Promise<AccessToken> {
    const token = this.#token;
    if (token !== null && Date.now() < token.expiresAt - TOKEN_REFRESH_MARGIN_MS) return Promise.resolve(token);
    this.#refreshing ??= this.#exchangeRefreshToken().finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #exchangeRefreshToken(): Promise<AccessToken> {
    const url = new URL(FIREBASE_TOKEN_URL);
    url.searchParams.set('key', this.#firebaseApiKey);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.#refreshToken }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (cause) {
      throw new GatherError('network', 'Firebase unreachable while refreshing the access token', { cause });
    }
    const body = await readBody(response);
    if (!response.ok)
      throw new GatherError(
        'auth',
        `Firebase rejected the refresh token (HTTP ${response.status}): GATHER_REFRESH_TOKEN or GATHER_FIREBASE_API_KEY is wrong or revoked`,
        { status: response.status, body },
      );
    const parsed = FirebaseToken.safeParse(body);
    if (!parsed.success) throw new GatherError('decode', 'Unexpected Firebase response', { body, cause: parsed.error });
    const { access_token, expires_in, refresh_token, user_id } = parsed.data;
    if (refresh_token !== undefined) this.#refreshToken = refresh_token;
    const fresh: AccessToken = {
      value: access_token,
      expiresAt: Date.now() + expires_in * 1000,
      userId: user_id ?? null,
    };
    this.#token = fresh;
    return fresh;
  }
}

async function readBody(response: Response): Promise<unknown> {
  const bytes = await response.bytes();
  if (bytes.length === 0) return null;
  const type = response.headers.get('content-type') ?? '';
  const text = (): string => new TextDecoder().decode(bytes);
  const attempts: readonly (() => unknown)[] = type.includes('json')
    ? [() => JSON.parse(text())]
    : type.includes('msgpack') || type.includes('octet-stream')
      ? [() => decodeMsgpack(bytes), () => JSON.parse(text())]
      : [() => JSON.parse(text()), () => decodeMsgpack(bytes)];
  for (const attempt of attempts) {
    try {
      return attempt();
    } catch {
      continue;
    }
  }
  return text();
}
