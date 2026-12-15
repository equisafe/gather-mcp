#!/usr/bin/env bun
import { GatherChat } from './chat.ts';
import { readEnv } from './env.ts';
import { GatherClient, GatherError } from './gather.ts';

const env = readEnv();
const gather = new GatherClient({
  refreshToken: env.GATHER_REFRESH_TOKEN,
  firebaseApiKey: env.GATHER_FIREBASE_API_KEY,
  spaceId: env.GATHER_SPACE_ID,
});
const chat = new GatherChat(gather);

async function step(label: string, run: () => Promise<string>): Promise<void> {
  try {
    console.log(`✅ ${label}: ${await run()}`);
  } catch (error) {
    const reason = error instanceof GatherError ? `${error.kind} ${error.status ?? ''} ${error.message}` : String(error);
    console.log(`❌ ${label}: ${reason}`);
  }
}

await step('account', async () => (await chat.me()).name);

await step('members', async () => {
  const members = await chat.members();
  const active = members.filter((member) => member.active);
  return `${members.length} people, ${active.length} active, ${members.filter((member) => member.online).length} online`;
});

const channels = await chat.channels();
await step('channels', async () =>
  [...Map.groupBy(channels, (channel) => channel.type)].map(([type, list]) => `${type} ${list.length}`).join(', '),
);

for (const channel of [channels.find((c) => c.type !== 'DirectMessage'), channels.find((c) => c.type === 'DirectMessage')]) {
  if (channel === undefined) continue;
  await step(`read ${channel.type}`, async () => {
    const page = await chat.read(channel.id, { pages: 2 });
    const thread = page.messages.find((message) => message.replies > 0);
    const details = [
      `${page.messages.length} messages`,
      `${page.skipped} skipped`,
      `cursor ${page.olderCursor === null ? 'end' : 'more'}`,
      `${page.messages.filter((m) => m.reactions.length > 0).length} with reactions`,
      `${page.messages.filter((m) => m.attachments.length > 0).length} with attachments`,
    ];
    if (thread !== undefined) {
      const replies = await chat.read(channel.id, { threadParentId: thread.id });
      details.push(`thread ${replies.messages.length}/${thread.replies} replies`);
    }
    return details.join(', ');
  });
}
