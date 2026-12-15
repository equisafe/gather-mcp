import { basename } from 'node:path';
import { z } from 'zod';
import { GatherError, type GatherClient } from './gather.ts';
import { Directory, groupBy, parseModels } from './models.ts';
import { fetchMembers, type Member } from './roster.ts';
import {
  ChannelsResponse,
  ChatChannel,
  ChatChannelMember,
  ChatMessage,
  ChatMessageReaction,
  Me,
  MessagesResponse,
  SentMessage,
  UserFile,
  type ChannelId,
  type ChannelType,
  type CursorId,
  type MessageId,
  type SpaceUserId,
} from './schema.ts';

const CHANNELS = ['chat', 'channels'] as const;
const FILES = ['chat', 'chats', 'files'] as const;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const UploadedFile = z.object({ id: z.string().min(1) });
const Ignored = z.unknown();

export interface Channel {
  readonly id: ChannelId;
  readonly type: ChannelType;
  readonly name: string;
  readonly description: string | null;
  readonly memberIds: readonly SpaceUserId[];
  readonly members: readonly string[];
  readonly updatedAt: Date;
}

export interface Reaction {
  readonly code: string;
  readonly by: readonly string[];
}

export interface Attachment {
  readonly name: string;
  readonly mimeType: string | null;
  readonly url: string | null;
}

export interface Message {
  readonly id: MessageId;
  readonly at: Date;
  readonly authorId: SpaceUserId;
  readonly author: string;
  readonly text: string;
  readonly type: string;
  readonly edited: boolean;
  readonly threadParentId: MessageId | null;
  readonly replies: number;
  readonly lastReplyAt: Date | null;
  readonly reactions: readonly Reaction[];
  readonly attachments: readonly Attachment[];
}

export interface MessagePage {
  readonly messages: readonly Message[];
  readonly olderCursor: CursorId | null;
  readonly skipped: number;
}

export interface ReadOptions {
  readonly threadParentId?: MessageId | undefined;
  readonly cursor?: CursorId | undefined;
  readonly pages?: number | undefined;
}

export interface Upload {
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export type AttachmentSource =
  | { readonly kind: 'path'; readonly path: string; readonly name?: string | undefined }
  | { readonly kind: 'url'; readonly url: string; readonly name?: string | undefined };

const MEMBERS_TTL_MS = 10 * 60 * 1000;
const MEMBERS_RETRY_MS = 60 * 1000;

interface Roster {
  readonly members: readonly Member[];
  readonly loadedAt: number;
}

export class GatherChat {
  readonly #gather: GatherClient;
  readonly #fetchMembers: (gather: GatherClient) => Promise<readonly Member[]>;
  #directory = new Directory();
  #roster: Roster | null = null;
  #loading: Promise<Roster> | null = null;
  #failedAt = 0;
  #me: Me | null = null;

  constructor(gather: GatherClient, loadMembers: (gather: GatherClient) => Promise<readonly Member[]> = fetchMembers) {
    this.#gather = gather;
    this.#fetchMembers = loadMembers;
  }

  async me(): Promise<Me> {
    if (this.#me === null) this.#me = await this.#gather.request('GET', ['users', 'me'], Me);
    this.#directory.add(this.#me.id, this.#me.name);
    return this.#me;
  }

  async members(): Promise<readonly Member[]> {
    const roster = this.#roster;
    if (roster !== null && Date.now() - roster.loadedAt < MEMBERS_TTL_MS) return roster.members;
    this.#loading ??= this.#fetchMembers(this.#gather)
      .then((members): Roster => {
        const directory = new Directory();
        for (const member of members) directory.add(member.id, member.name, member.active);
        this.#directory = directory;
        const fresh = { members, loadedAt: Date.now() };
        this.#roster = fresh;
        return fresh;
      })
      .finally(() => {
        this.#loading = null;
      });
    return (await this.#loading).members;
  }

  async #names(): Promise<Directory> {
    if (Date.now() - this.#failedAt > MEMBERS_RETRY_MS)
      try {
        await this.members();
      } catch (error) {
        this.#failedAt = Date.now();
        console.error(`gather-mcp: member names unavailable (${error instanceof Error ? error.message : String(error)})`);
      }
    await this.me();
    return this.#directory;
  }

  async channels(): Promise<readonly Channel[]> {
    const [me, names, body] = await Promise.all([
      this.me(),
      this.#names(),
      this.#gather.request('GET', CHANNELS, ChannelsResponse),
    ]);
    const channels = parseModels(body.serializedModels, 'ChatChannel', ChatChannel).items;
    const members = groupBy(
      parseModels(body.serializedModels, 'ChatChannelMember', ChatChannelMember).items,
      (member) => member.chatChannelId,
    );
    return channels
      .map((channel): Channel => {
        const memberIds = (members.get(channel.id) ?? []).map((member) => member.spaceUserId);
        const others = memberIds.filter((id) => id !== me.id);
        const direct = channel.type === 'DirectMessage';
        const shown = direct && others.length === 0 ? memberIds : others;
        return {
          id: channel.id,
          type: channel.type,
          name: direct || channel.name === null || channel.name === '' ? shown.map((id) => names.label(id)).join(', ') || '(me)' : channel.name,
          description: channel.description === '' ? null : channel.description,
          memberIds,
          members: memberIds.map((id) => names.label(id)),
          updatedAt: channel.updatedAt,
        };
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async resolve(ref: string): Promise<Channel> {
    const [channels, names] = await Promise.all([this.channels(), this.#names()]);
    const raw = ref.trim();
    const wanted = raw.replace(/^[#@]/, '').toLowerCase();
    const person = names.find(wanted);
    const direct = channels.filter((channel) => channel.type === 'DirectMessage');
    const found =
      channels.find((channel) => channel.id === raw) ??
      (raw.startsWith('@') || person !== undefined
        ? direct.find((channel) => person !== undefined && channel.memberIds.includes(person))
        : undefined) ??
      channels.find((channel) => channel.name.toLowerCase() === wanted) ??
      channels.find((channel) => channel.name.toLowerCase().includes(wanted));
    if (found === undefined)
      throw new Error(
        person === undefined
          ? `Channel not found: ${ref}. Call gather_list_channels to see ids and names.`
          : `No direct message with ${names.label(person)} for this account yet. Open it in Gather first.`,
      );
    return found;
  }

  async read(channelId: ChannelId, options: ReadOptions = {}): Promise<MessagePage> {
    const names = await this.#names();
    const pages = Math.max(1, Math.min(options.pages ?? 1, 20));
    const messages: Message[] = [];
    let cursor = options.cursor ?? null;
    let skipped = 0;
    for (let page = 0; page < pages; page += 1) {
      const body = await this.#gather.request('GET', [...CHANNELS, channelId, 'messages'], MessagesResponse, {
        query: { threadParentId: options.threadParentId, previousCursorId: cursor ?? undefined },
      });
      const parsed = this.#messages(body, names);
      messages.push(...parsed.messages);
      skipped += parsed.skipped;
      cursor = body.cursors.previousCursorId;
      if (cursor === null) break;
    }
    const unique = [...new Map(messages.map((message) => [message.id, message])).values()];
    return {
      messages: unique.sort((a, b) => a.at.getTime() - b.at.getTime()),
      olderCursor: cursor,
      skipped,
    };
  }

  async send(
    channelId: ChannelId,
    text: string,
    options: { readonly threadParentId?: MessageId | undefined; readonly fileIds?: readonly string[] | undefined } = {},
  ): Promise<MessageId> {
    const sent = await this.#gather.request('POST', [...CHANNELS, channelId, 'messages'], SentMessage, {
      body: {
        message: text,
        ...(options.threadParentId === undefined ? {} : { threadParentId: options.threadParentId }),
        ...(options.fileIds === undefined || options.fileIds.length === 0 ? {} : { files: [...options.fileIds] }),
      },
    });
    return sent.message.id;
  }

  async react(channelId: ChannelId, messageId: MessageId, code: string, present: boolean): Promise<void> {
    try {
      await this.#gather.request(present ? 'POST' : 'DELETE', [...CHANNELS, channelId, 'messages', messageId, 'reactions'], Ignored, {
        body: { code },
      });
    } catch (error) {
      const alreadyAbsent = !present && error instanceof GatherError && error.status === 404;
      if (!alreadyAbsent) throw error;
    }
  }

  async upload(file: Upload): Promise<string> {
    if (file.bytes.length > MAX_ATTACHMENT_BYTES)
      throw new Error(`${file.fileName} exceeds ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
    const form = new FormData();
    form.append('fileName', file.fileName);
    form.append('type', 'ChatAttachment');
    form.append('file', new Blob([file.bytes], { type: file.mimeType }), file.fileName);
    const uploaded = await this.#gather.request('POST', FILES, UploadedFile, { body: form });
    return uploaded.id;
  }

  async load(source: AttachmentSource): Promise<Upload> {
    if (source.kind === 'path') {
      const file = Bun.file(source.path);
      if (!(await file.exists())) throw new Error(`File not found: ${source.path}`);
      return {
        fileName: source.name ?? basename(source.path),
        mimeType: file.type || 'application/octet-stream',
        bytes: await file.bytes(),
      };
    }
    const url = new URL(source.url);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`Unsupported URL: ${source.url}`);
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}): ${source.url}`);
    const bytes = await response.bytes();
    return {
      fileName: source.name ?? (basename(url.pathname) || 'file'),
      mimeType: response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream',
      bytes,
    };
  }

  #messages(body: MessagesResponse, names: Directory): { readonly messages: readonly Message[]; readonly skipped: number } {
    const models = body.serializedModels;
    const parsed = parseModels(models, 'ChatMessage', ChatMessage);
    const reactions = groupBy(parseModels(models, 'ChatMessageReaction', ChatMessageReaction).items, (r) => r.chatMessageId);
    const files = groupBy(parseModels(models, 'UserFile', UserFile).items, (f) => f.chatMessageId);
    const messages = parsed.items.map((message): Message => {
      const byCode = groupBy(reactions.get(message.id) ?? [], (reaction) => reaction.code);
      return {
        id: message.id,
        at: message.createdAt,
        authorId: message.spaceUserId,
        author: names.label(message.spaceUserId),
        text: names.humanize(message.message),
        type: message.type,
        edited: message.editedAt !== null,
        threadParentId: message.threadParentId,
        replies: message.computedThreadPreview?.replyCount ?? 0,
        lastReplyAt: message.computedThreadPreview?.lastReplyAt ?? null,
        reactions: [...byCode].map(([code, list]) => ({
          code,
          by: list.map((reaction) => names.label(reaction.spaceUserId)),
        })),
        attachments: (files.get(message.id) ?? []).map((file) => ({
          name: file.fileName,
          mimeType: file.mimeType,
          url: file.downloadFileUrl,
        })),
      };
    });
    return { messages, skipped: parsed.skipped };
  }
}
