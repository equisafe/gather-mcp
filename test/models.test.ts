import { describe, expect, test } from 'bun:test';
import { encode, ExtData } from '@msgpack/msgpack';
import { readEnv } from '../src/env.ts';
import { decodeMsgpack, parseSpaceId } from '../src/gather.ts';
import { Directory, groupBy, parseModels, toJson } from '../src/models.ts';
import { membersFromPatches } from '../src/roster.ts';
import { ChatChannel, ChatMessage, Me, MessagesResponse, SpaceUserId } from '../src/schema.ts';

const SPACE = '11111111-aaaa-4bbb-8ccc-222222222222';
const at = (millis: number): ExtData => new ExtData(1, encode(millis));
const nil = new ExtData(4, new Uint8Array());
const env = { GATHER_REFRESH_TOKEN: 'token', GATHER_FIREBASE_API_KEY: 'key', GATHER_SPACE_ID: SPACE };

describe('parseSpaceId', () => {
  test('accepts a UUID or an app URL', () => {
    expect(parseSpaceId(`https://app.v2.gather.town/app/${SPACE.toUpperCase()}/office`)).toBe(parseSpaceId(SPACE));
    expect(() => parseSpaceId('not-a-space')).toThrow('Invalid GATHER_SPACE_ID');
  });
});

describe('readEnv', () => {
  test('requires the token, the Firebase key and the space', () => {
    expect(() => readEnv({ ...env, GATHER_REFRESH_TOKEN: undefined })).toThrow('GATHER_REFRESH_TOKEN is missing');
    expect(() => readEnv({ ...env, GATHER_FIREBASE_API_KEY: ' ' })).toThrow('GATHER_FIREBASE_API_KEY is empty');
    expect(() => readEnv({ ...env, GATHER_SPACE_ID: undefined })).toThrow('GATHER_SPACE_ID is missing');
    expect(readEnv({ ...env, GATHER_REFRESH_TOKEN: ' token ' })).toEqual(env);
  });
});

describe('Gather msgpack', () => {
  const payload = {
    cursors: { previousCursorId: 'cursor-1', nextCursorId: nil },
    serializedModels: {
      ChatMessage: [
        {
          id: 'm1',
          message: 'hi <@u1>',
          spaceId: SPACE,
          spaceUserId: 'u9',
          chatChannelId: 'c1',
          threadParentId: nil,
          showThreadReplyInChannel: false,
          editedAt: nil,
          computedThreadPreview: { replyCount: 2, lastReplyAt: at(5000), replyingUserIds: ['u1'] },
          type: 'Regular',
          createdAt: at(1000),
          updatedAt: at(1000),
        },
        { id: 'broken' },
      ],
    },
  };

  test('decodes extension 1 as Date and extension 4 as null', () => {
    const page = MessagesResponse.parse(decodeMsgpack(encode(payload)));
    expect(page.cursors.nextCursorId).toBeNull();
    const { items, skipped } = parseModels(page.serializedModels, 'ChatMessage', ChatMessage);
    expect(skipped).toBe(1);
    expect(items[0]?.createdAt.getTime()).toBe(1000);
    expect(items[0]?.threadParentId).toBeNull();
    expect(items[0]?.editedAt).toBeNull();
    expect(items[0]?.computedThreadPreview?.replyCount).toBe(2);
    expect(items[0]?.computedThreadPreview?.lastReplyAt?.getTime()).toBe(5000);
  });

  test('parses a channel', () => {
    const channel = ChatChannel.parse(
      decodeMsgpack(
        encode({ id: 'c1', name: 'DM/x', description: '', type: 'DirectMessage', creatorId: 'u1', createdAt: at(1), updatedAt: at(2) }),
      ),
    );
    expect(channel.type).toBe('DirectMessage');
    expect(channel.updatedAt.getTime()).toBe(2);
  });
});

test('users/me', () => {
  expect(Me.safeParse({ id: 'u1', name: 'Alice', spaceId: SPACE }).success).toBe(true);
  expect(Me.safeParse({ id: 'u1', name: 'Alice', spaceId: 'not-a-uuid' }).success).toBe(false);
});

describe('Directory', () => {
  const u9 = SpaceUserId.parse('u9');

  test('humanizes known mentions only', () => {
    const directory = new Directory({ u1: 'Alice' });
    directory.add(u9, 'Bob Martin');
    expect(directory.humanize('hi <@u1> and <@u9>, <@unknown>')).toBe('hi @Alice and @Bob Martin, <@unknown>');
  });

  test('finds by full name or first name', () => {
    const directory = new Directory();
    directory.add(u9, 'Bob Martin');
    expect(directory.find('bob martin')).toBe(u9);
    expect(directory.find('Bob')).toBe(u9);
    expect(directory.find('Carol')).toBeUndefined();
  });

  test('ignores accents and case and accepts a prefix', () => {
    const fred = SpaceUserId.parse('u1');
    const directory = new Directory({ u1: 'Frédéric', u2: 'Marie Curie', u3: 'Marine' });
    expect(directory.find('fred')).toBe(fred);
    expect(directory.find('FREDERIC')).toBe(fred);
    expect(directory.find('curie')).toBe(SpaceUserId.parse('u2'));
    expect(directory.find('mar')).toBeUndefined();
    expect(directory.find('marine')).toBe(SpaceUserId.parse('u3'));
  });

  test('prefers active members over deactivated ones', () => {
    const directory = new Directory();
    directory.add(SpaceUserId.parse('old'), 'Fred Old', false);
    directory.add(SpaceUserId.parse('new'), 'Fred New');
    expect(directory.find('fred')).toBe(SpaceUserId.parse('new'));
    expect(directory.find('fred old')).toBe(SpaceUserId.parse('old'));
  });
});

describe('membersFromPatches', () => {
  test('keeps SpaceUser models and their status', () => {
    const user = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
      op: 'addmodel',
      model: 'SpaceUser',
      data: { id, name, position: new ExtData(0, new Uint8Array(2)), ...extra },
    });
    const members = membersFromPatches([
      user('u1', 'Alice', { coreRole: 'Admin', connected: true, timezone: 'Europe/Paris' }),
      user('u2', 'Bob', { coreRole: 'DeactivatedMember', lastOnlineAt: new Date(0) }),
      { op: 'addmodel', model: 'ChatChannel', data: { id: 'c1', name: 'general' } },
      { op: 'addmodel', model: 'SpaceUser', data: { id: 'broken' } },
      'noise',
    ]);
    expect(members).toEqual([
      { id: SpaceUserId.parse('u1'), name: 'Alice', role: 'Admin', active: true, online: true, bot: false, timezone: 'Europe/Paris', lastOnlineAt: null },
      { id: SpaceUserId.parse('u2'), name: 'Bob', role: 'DeactivatedMember', active: false, online: false, bot: false, timezone: null, lastOnlineAt: new Date(0) },
    ]);
  });
});

test('groupBy', () => {
  const groups = groupBy([1, 2, 3, 4], (n) => n % 2);
  expect(groups.get(0)).toEqual([2, 4]);
  expect(groups.get(1)).toEqual([1, 3]);
});

test('toJson', () => {
  expect(toJson({ d: new Date(0), b: new Uint8Array(3), m: new Map([['k', 1n]]), n: Number.NaN, u: undefined })).toEqual({
    d: '1970-01-01T00:00:00.000Z',
    b: '<3 bytes>',
    m: { k: '1' },
    n: null,
    u: null,
  });
});
