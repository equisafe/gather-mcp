import { encode } from '@msgpack/msgpack';
import { z } from 'zod';
import { decodeMsgpack, GatherError, type GatherClient } from './gather.ts';
import { SpaceUserId } from './schema.ts';

const GATEWAY_URL = 'wss://game-router.v2.gather.town/gather-game-v2';
const ROSTER_TIMEOUT_MS = 15_000;
const BAD_AUTHENTICATION = 4030;

export const MemberRole = z.enum(['Owner', 'Admin', 'Builder', 'Member', 'Guest', 'DeactivatedMember']).or(z.string());
export type MemberRole = z.infer<typeof MemberRole>;

const SpaceUserModel = z.object({
  id: SpaceUserId,
  name: z.string(),
  coreRole: MemberRole.nullable().default(null),
  connected: z.boolean().nullable().default(null),
  isBot: z.boolean().nullable().default(null),
  timezone: z.string().nullable().default(null),
  lastOnlineAt: z.date().nullable().default(null),
});

const Patch = z.object({ op: z.string(), model: z.string(), data: z.unknown() });

const FullStateChunk = z.object({
  type: z.literal('FullStateChunk'),
  fullStatePatches: z.array(z.unknown()),
  chunkConfig: z.object({ id: z.string(), totalChunks: z.number().int().positive(), chunkIndex: z.number().int().min(0) }),
});

export interface Member {
  readonly id: SpaceUserId;
  readonly name: string;
  readonly role: MemberRole | null;
  readonly active: boolean;
  readonly online: boolean;
  readonly bot: boolean;
  readonly timezone: string | null;
  readonly lastOnlineAt: Date | null;
}

export function membersFromPatches(patches: readonly unknown[]): readonly Member[] {
  const members = new Map<SpaceUserId, Member>();
  for (const raw of patches) {
    const patch = Patch.safeParse(raw);
    if (!patch.success || patch.data.op !== 'addmodel' || patch.data.model !== 'SpaceUser') continue;
    const user = SpaceUserModel.safeParse(patch.data.data);
    if (!user.success) continue;
    const { id, name, coreRole, connected, isBot, timezone, lastOnlineAt } = user.data;
    members.set(id, {
      id,
      name,
      role: coreRole,
      active: coreRole !== 'DeactivatedMember',
      online: connected === true,
      bot: isBot === true,
      timezone,
      lastOnlineAt,
    });
  }
  return [...members.values()];
}

export async function fetchMembers(gather: GatherClient): Promise<readonly Member[]> {
  const { jwt, authUserId } = await gather.credentials();
  const url = new URL(GATEWAY_URL);
  url.searchParams.set('spaceId', gather.spaceId);
  url.searchParams.set('authUserId', authUserId);
  const patches = await new Promise<readonly unknown[]>((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    const chunks = new Map<number, readonly unknown[]>();
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      outcome();
    };
    const timer = setTimeout(
      () => finish(() => reject(new GatherError('network', 'Gather member list timed out'))),
      ROSTER_TIMEOUT_MS,
    );
    socket.addEventListener('open', () => {
      socket.send(encode({ type: 'Authenticate', credential: { type: 'JWT', jwt } }));
      socket.send(encode({ type: 'ConnectToSpace', spaceId: gather.spaceId }));
      socket.send(encode({ type: 'Subscribe' }));
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      const chunk = FullStateChunk.safeParse(decodeMsgpack(new Uint8Array(event.data)));
      if (!chunk.success) return;
      chunks.set(chunk.data.chunkConfig.chunkIndex, chunk.data.fullStatePatches);
      if (chunks.size === chunk.data.chunkConfig.totalChunks)
        finish(() => resolve([...chunks].sort(([a], [b]) => a - b).flatMap(([, list]) => list)));
    });
    socket.addEventListener('close', (event: CloseEvent) =>
      finish(() =>
        reject(
          event.code === BAD_AUTHENTICATION
            ? new GatherError('auth', 'Gather refused the access token for the member list')
            : new GatherError('network', `Gather member list closed early (${event.code} ${event.reason})`.trim()),
        ),
      ),
    );
    socket.addEventListener('error', () =>
      finish(() => reject(new GatherError('network', 'Gather member list unreachable'))),
    );
  });
  return membersFromPatches(patches);
}
