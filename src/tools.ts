import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AttachmentSource, Channel, GatherChat, Message } from './chat.ts';
import { GatherError, type GatherClient } from './gather.ts';
import { toJson } from './models.ts';
import { CursorId, MessageId, QueryShape, type Json } from './schema.ts';

const Anything = z.unknown();

const fold = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

const ok = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(toJson(value), null, 2) }],
});

function fail(error: unknown): CallToolResult {
  const detail: Json =
    error instanceof GatherError
      ? { error: error.message, kind: error.kind, status: error.status, body: toJson(error.body) }
      : { error: error instanceof Error ? error.message : String(error) };
  return { content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }], isError: true };
}

const safely =
  <A>(run: (args: A) => Promise<unknown>) =>
  async (args: A): Promise<CallToolResult> => {
    try {
      return ok(await run(args));
    } catch (error) {
      return fail(error);
    }
  };

const ChannelRef = z
  .string()
  .min(1)
  .describe('Channel id, channel name (#general), or a person name for their direct message (@Alice or Alice)');

const Attachment = z
  .object({
    path: z.string().min(1).optional().describe('Absolute path of a local file'),
    url: z.url().optional().describe('http(s) URL of a file to download and send'),
    name: z.string().min(1).optional().describe('File name shown in Gather'),
  })
  .refine((attachment) => (attachment.path === undefined) !== (attachment.url === undefined), {
    error: 'Provide exactly one of path or url',
  });
type Attachment = z.infer<typeof Attachment>;

const toSource = (attachment: Attachment): AttachmentSource =>
  attachment.path !== undefined
    ? { kind: 'path', path: attachment.path, name: attachment.name }
    : { kind: 'url', url: attachment.url ?? '', name: attachment.name };

const KIND_TYPES = {
  channels: ['Public', 'Private'],
  dms: ['DirectMessage'],
  meetings: ['Meeting'],
} as const satisfies Record<string, readonly string[]>;

const channelView = (channel: Channel) => ({
  id: channel.id,
  type: channel.type,
  name: channel.name,
  ...(channel.description === null ? {} : { description: channel.description }),
  members: channel.members.length > 8 ? `${channel.members.length} members` : channel.members,
  updatedAt: channel.updatedAt,
});

const messageView = (message: Message) => ({
  id: message.id,
  at: message.at,
  author: message.author,
  text: message.text,
  ...(message.type === 'Regular' ? {} : { type: message.type }),
  ...(message.edited ? { edited: true } : {}),
  ...(message.replies > 0 ? { replies: message.replies, lastReplyAt: message.lastReplyAt } : {}),
  ...(message.reactions.length > 0 ? { reactions: message.reactions } : {}),
  ...(message.attachments.length > 0 ? { attachments: message.attachments } : {}),
});

export function registerTools(server: McpServer, gather: GatherClient, chat: GatherChat): void {
  server.registerTool(
    'gather_whoami',
    {
      description: 'Connected Gather account (id, name) and the space in use.',
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safely(async () => ({ ...(await chat.me()), spaceId: gather.spaceId })),
  );

  server.registerTool(
    'gather_list_channels',
    {
      description:
        "Lists the connected account's Gather conversations, most recently active first: public and private channels, direct messages (DirectMessage) and meeting channels. Returns the id to pass to the other tools.",
      inputSchema: {
        kind: z
          .enum(['all', 'channels', 'dms', 'meetings'])
          .default('all')
          .describe('channels = public and private, dms = direct messages'),
        search: z.string().optional().describe('Text to look for in the name or the members'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safely(async ({ kind, search }: { kind: 'all' | 'channels' | 'dms' | 'meetings'; search?: string | undefined }) => {
      const wanted = search?.trim().toLowerCase();
      const channels = (await chat.channels()).filter(
        (channel) =>
          (kind === 'all' || (KIND_TYPES[kind] as readonly string[]).includes(channel.type)) &&
          (wanted === undefined || `${channel.name} ${channel.members.join(' ')}`.toLowerCase().includes(wanted)),
      );
      return { total: channels.length, channels: channels.map(channelView) };
    }),
  );

  server.registerTool(
    'gather_read_messages',
    {
      description:
        'Reads a Gather channel or direct message, oldest first (100 messages per page). The main feed does not include thread replies: a message with `replies` has a thread, read it by passing its id as threadParentId. To go further back, pass `olderCursor` as cursor or raise pages.',
      inputSchema: {
        channel: ChannelRef,
        threadParentId: MessageId.optional().describe('Parent message id: reads the replies of that thread'),
        cursor: CursorId.optional().describe('olderCursor returned by a previous call'),
        pages: z.number().int().min(1).max(20).default(1).describe('Number of 100-message pages to fetch'),
        last: z.number().int().min(1).max(2000).optional().describe('Keep only the N most recent messages'),
        since: z.iso.datetime({ offset: true }).optional().describe('Keep only messages after this ISO 8601 date'),
        contains: z.string().min(1).optional().describe('Case-insensitive filter on text or author'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safely(
      async (args: {
        channel: string;
        threadParentId?: MessageId | undefined;
        cursor?: CursorId | undefined;
        pages: number;
        last?: number | undefined;
        since?: string | undefined;
        contains?: string | undefined;
      }) => {
        const channel = await chat.resolve(args.channel);
        const page = await chat.read(channel.id, { threadParentId: args.threadParentId, cursor: args.cursor, pages: args.pages });
        const since = args.since === undefined ? null : new Date(args.since).getTime();
        const needle = args.contains?.toLowerCase();
        const filtered = page.messages.filter(
          (message) =>
            (since === null || message.at.getTime() >= since) &&
            (needle === undefined || `${message.author} ${message.text}`.toLowerCase().includes(needle)),
        );
        const kept = args.last === undefined ? filtered : filtered.slice(-args.last);
        return {
          channel: channelView(channel),
          ...(args.threadParentId === undefined ? {} : { threadParentId: args.threadParentId }),
          count: kept.length,
          olderCursor: page.olderCursor,
          ...(page.skipped > 0 ? { skipped: page.skipped } : {}),
          messages: kept.map(messageView),
        };
      },
    ),
  );

  server.registerTool(
    'gather_send_message',
    {
      description:
        'Sends a message as the connected account: in a channel, in a direct message (channel = the person name), or as a thread reply (threadParentId). Links go in the text as is. Images and files go in attachments (local path or URL). Mentions: <@spaceUserId>, see gather_people.',
      inputSchema: {
        channel: ChannelRef,
        text: z.string().default('').describe('Message text, links included'),
        threadParentId: MessageId.optional().describe('Id of the message to reply to in a thread'),
        attachments: z.array(Attachment).max(10).default([]).describe('Images or files to attach'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    safely(
      async (args: { channel: string; text: string; threadParentId?: MessageId | undefined; attachments: Attachment[] }) => {
        if (args.text.trim() === '' && args.attachments.length === 0) throw new Error('Empty message: provide text or an attachment');
        const channel = await chat.resolve(args.channel);
        const fileIds: string[] = [];
        for (const attachment of args.attachments) fileIds.push(await chat.upload(await chat.load(toSource(attachment))));
        const messageId = await chat.send(channel.id, args.text, { threadParentId: args.threadParentId, fileIds });
        return {
          sent: true,
          channel: channelView(channel),
          messageId,
          ...(args.threadParentId === undefined ? {} : { threadParentId: args.threadParentId }),
          attachments: fileIds.length,
        };
      },
    ),
  );

  server.registerTool(
    'gather_react',
    {
      description:
        'Adds or removes an emoji reaction on a message (main feed or thread). `emoji` is the Gather code: +1, check_mark_button, eyes, heart, joy, fire, tada, pray...',
      inputSchema: {
        channel: ChannelRef,
        messageId: MessageId,
        emoji: z.string().min(1).describe('Gather emoji code, without colons'),
        remove: z.boolean().default(false),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    safely(async (args: { channel: string; messageId: MessageId; emoji: string; remove: boolean }) => {
      const channel = await chat.resolve(args.channel);
      const code = args.emoji.replace(/^:|:$/g, '');
      await chat.react(channel.id, args.messageId, code, !args.remove);
      return { ok: true, action: args.remove ? 'removed' : 'added', emoji: code, messageId: args.messageId, channel: channel.name };
    }),
  );

  server.registerTool(
    'gather_people',
    {
      description:
        "People of the space, read live from Gather (name, role, online now, time zone). Use it to find someone's id for a <@id> mention or to check who is online. Deactivated members are hidden unless includeInactive is set.",
      inputSchema: {
        search: z.string().min(1).optional().describe('Part of a name, accents and case ignored'),
        onlineOnly: z.boolean().default(false).describe('Only people connected right now'),
        includeInactive: z.boolean().default(false).describe('Also list deactivated members'),
      },
      annotations: { readOnlyHint: true },
    },
    safely(async ({ search, onlineOnly, includeInactive }) => {
      const [me, members] = await Promise.all([chat.me(), chat.members()]);
      const wanted = search === undefined ? null : fold(search);
      const people = members
        .filter((member) => includeInactive || member.active)
        .filter((member) => !onlineOnly || member.online)
        .filter((member) => wanted === null || fold(member.name).includes(wanted))
        .toSorted((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
      return { me: { id: me.id, name: me.name }, count: people.length, people };
    }),
  );

  server.registerTool(
    'gather_get',
    {
      description:
        'Raw read-only GET on the Gather v2 space API (https://api.v2.gather.town/api/v2/spaces/<spaceId>/<path>), to explore what the other tools do not cover. Msgpack is decoded to JSON.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .refine((path) => !path.split('/').some((segment) => segment === '..' || segment === '.'), 'Invalid path')
          .describe('Path relative to the space, e.g. chat/channels'),
        query: QueryShape.optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safely(async (args: { path: string; query?: Record<string, string | number | boolean> | undefined }) =>
      gather.request('GET', args.path.split('/').filter(Boolean), Anything, args.query === undefined ? {} : { query: args.query }),
    ),
  );
}
