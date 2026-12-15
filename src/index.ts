#!/usr/bin/env bun
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GatherChat } from './chat.ts';
import { readEnv } from './env.ts';
import { GatherClient } from './gather.ts';
import { Directory } from './models.ts';
import { registerTools } from './tools.ts';

const VERSION = '0.4.0';

try {
  const env = readEnv();
  const gather = new GatherClient({
    refreshToken: env.GATHER_REFRESH_TOKEN,
    firebaseApiKey: env.GATHER_FIREBASE_API_KEY,
    spaceId: env.GATHER_SPACE_ID,
  });
  const server = new McpServer({ name: 'gather', version: VERSION });
  registerTools(server, gather, new GatherChat(gather, new Directory(env.GATHER_PEOPLE)));
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
