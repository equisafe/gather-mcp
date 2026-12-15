import { z } from 'zod';

export const SpaceId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  .brand<'SpaceId'>();
export type SpaceId = z.infer<typeof SpaceId>;

export const ChannelId = z.string().min(1).brand<'ChannelId'>();
export type ChannelId = z.infer<typeof ChannelId>;

export const MessageId = z.string().min(1).brand<'MessageId'>();
export type MessageId = z.infer<typeof MessageId>;

export const SpaceUserId = z.string().min(1).brand<'SpaceUserId'>();
export type SpaceUserId = z.infer<typeof SpaceUserId>;

export const CursorId = z.string().min(1).brand<'CursorId'>();
export type CursorId = z.infer<typeof CursorId>;

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export type QueryValue = string | number | boolean;
export type Query = Readonly<Record<string, QueryValue | undefined>>;

export const QueryShape = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

export const FirebaseToken = z.object({
  access_token: z.string().min(1),
  expires_in: z.string().regex(/^[1-9]\d*$/).transform(Number),
  refresh_token: z.string().min(1).optional(),
  user_id: z.string().min(1).optional(),
});

export const ChannelType = z.enum(['Public', 'Private', 'DirectMessage', 'Meeting']).or(z.string());
export type ChannelType = z.infer<typeof ChannelType>;

export const ChatChannel = z.object({
  id: ChannelId,
  name: z.string().nullable(),
  description: z.string().nullable().default(null),
  type: ChannelType,
  creatorId: SpaceUserId.nullable().default(null),
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type ChatChannel = z.infer<typeof ChatChannel>;

export const ChatChannelMember = z.object({
  chatChannelId: ChannelId,
  spaceUserId: SpaceUserId,
});
export type ChatChannelMember = z.infer<typeof ChatChannelMember>;

export const ThreadPreview = z.object({
  replyCount: z.number().int().nonnegative(),
  lastReplyAt: z.date().nullable(),
  replyingUserIds: z.array(SpaceUserId),
});
export type ThreadPreview = z.infer<typeof ThreadPreview>;

export const MessageType = z.enum(['Regular', 'System']).or(z.string());
export type MessageType = z.infer<typeof MessageType>;

export const ChatMessage = z.object({
  id: MessageId,
  message: z.string(),
  spaceUserId: SpaceUserId,
  chatChannelId: ChannelId,
  threadParentId: MessageId.nullable(),
  showThreadReplyInChannel: z.boolean().default(false),
  editedAt: z.date().nullable(),
  computedThreadPreview: ThreadPreview.nullable(),
  type: MessageType,
  createdAt: z.date(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ChatMessageReaction = z.object({
  chatMessageId: MessageId,
  spaceUserId: SpaceUserId,
  code: z.string().min(1),
});
export type ChatMessageReaction = z.infer<typeof ChatMessageReaction>;

export const UserFile = z.object({
  chatMessageId: MessageId.nullable(),
  fileName: z.string(),
  mimeType: z.string().nullable(),
  downloadFileUrl: z.string().nullable(),
});
export type UserFile = z.infer<typeof UserFile>;

export const Cursors = z.object({
  previousCursorId: CursorId.nullable(),
  nextCursorId: CursorId.nullable(),
});
export type Cursors = z.infer<typeof Cursors>;

export const ModelArrays = z.record(z.string(), z.array(z.unknown()));

export const ChannelsResponse = z.object({ serializedModels: ModelArrays });

export const MessagesResponse = z.object({
  cursors: Cursors,
  serializedModels: ModelArrays,
});
export type MessagesResponse = z.infer<typeof MessagesResponse>;

export const Me = z.object({
  id: SpaceUserId,
  name: z.string(),
  spaceId: SpaceId,
});
export type Me = z.infer<typeof Me>;

export const SentMessage = z.object({ message: z.object({ id: MessageId }) });
