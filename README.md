# gather-mcp

An [MCP](https://modelcontextprotocol.io) server for [Gather](https://gather.town) chat. It lets Claude, or any MCP client, read and write channels, direct messages and threads, send links, images and files, and add reactions.

Written in strict TypeScript and runs on [Bun](https://bun.sh). It talks to the internal API behind `app.v2.gather.town`, which Gather does not document: expect breaking changes on their side.

## Features

| | Capability |
|---|---|
| 📋 | List conversations: public and private channels, direct messages, meetings, sorted by activity |
| 📖 | Read a channel or a direct message by name (`#general`, `@Alice`, `Alice`) or id |
| 🧵 | Read thread replies |
| ⏪ | Page through the full history, filter by date, text or author |
| 😀 | See reactions, attachments (with download links) and reply counts |
| ✉️ | Post in a channel or a direct message |
| 🔗 | Send links |
| 🖼️ | Attach images and files from a local path or a URL |
| ↩️ | Reply in a thread |
| ✅ | Add or remove reactions |
| 👤 | Show authors, reactions and mentions by name, mention people (`<@spaceUserId>`) |
| 🟢 | See who is online, their role and time zone |

Example prompts:

- "Who am I on Gather?"
- "Who is online right now?"
- "Summarize what was said in #general this week"
- "Read the thread under the last message in #support and tell me if it was solved"
- "Reply to Alice that I will look at it this afternoon"
- "Send this screenshot to #engineering with the link to the PR"
- "Reply in that thread and add a ✅"

## How it works

The server acts as one Gather account, the one the refresh token belongs to. It sees exactly what that account sees and writes on its behalf. MCP clients such as Claude ask for confirmation before each write.

Authentication follows the web app: a Firebase refresh token is exchanged for a one-hour access token, which is renewed automatically.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `GATHER_REFRESH_TOKEN` | yes | Firebase refresh token of the account (see below) |
| `GATHER_FIREBASE_API_KEY` | yes | Firebase web API key of `app.v2.gather.town` (see below) |
| `GATHER_SPACE_ID` | yes | Space UUID, or an `app.v2.gather.town` URL that contains it |

Names of the other members are read live from Gather when needed and kept in memory for 10 minutes. Nothing is written to disk.

### Getting the token and the API key

Both live in the browser storage of `app.v2.gather.town`.

**Console.** Open `app.v2.gather.town` signed in, open DevTools (`Cmd + Option + I`), go to **Console** and run:

```js
(() => {
  const toClipboard = typeof copy === 'function' ? copy : null;
  const open = indexedDB.open('firebaseLocalStorageDb');
  open.onsuccess = () => {
    const read = open.result.transaction('firebaseLocalStorage').objectStore('firebaseLocalStorage').getAll();
    read.onsuccess = () => {
      const user = read.result.find((entry) => String(entry.fbase_key).startsWith('firebase:authUser'));
      if (!user) return console.error('No Firebase session: sign in to app.v2.gather.town first');
      const token = user.value.stsTokenManager.refreshToken;
      console.log('GATHER_FIREBASE_API_KEY', user.value.apiKey);
      if (toClipboard) {
        toClipboard(token);
        console.log('GATHER_REFRESH_TOKEN copied to the clipboard');
      } else {
        prompt('GATHER_REFRESH_TOKEN (Cmd + C to copy):', token);
      }
    };
  };
})();
```

If Chrome blocks pasting, type `allow pasting` first. DevTools' `copy()` only exists while the console evaluates the snippet, so it is captured up front; when it is unavailable, the token is shown in a prompt instead.

**Manually.** DevTools, **Application**, **IndexedDB**, `firebaseLocalStorageDb`, `firebaseLocalStorage`, then the `firebase:authUser:<apiKey>:[DEFAULT]` entry:

- `value.stsTokenManager.refreshToken` is `GATHER_REFRESH_TOKEN`. Do not use `accessToken`, it expires after an hour.
- `value.apiKey` is `GATHER_FIREBASE_API_KEY`.

**The space id** is the UUID in the `app.v2.gather.town` URL of your space.

### Security

- The refresh token grants full access to the Gather account. Keep it out of git, chats and tickets.
- It does not expire on its own. It is revoked when the account signs out everywhere or changes its password; the server then returns an `auth` error.

## Install

### Claude Code

```sh
bun install
bun run build
claude mcp add gather --scope user \
  -e GATHER_REFRESH_TOKEN='<token>' \
  -e GATHER_FIREBASE_API_KEY='<api key>' \
  -e GATHER_SPACE_ID='<space id>' \
  -- "$PWD/dist/gather-mcp"
```

Start a new session and check with `/mcp`.

### Claude Desktop, from source

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`, then quit and reopen the app:

```json
{
  "mcpServers": {
    "gather": {
      "command": "/absolute/path/to/gather-mcp/dist/gather-mcp",
      "env": {
        "GATHER_REFRESH_TOKEN": "<token>",
        "GATHER_FIREBASE_API_KEY": "<api key>",
        "GATHER_SPACE_ID": "<space id>"
      }
    }
  }
}
```

### Claude Desktop extension, for non-developers

`bun run pack` builds a one-click [MCP Bundle](https://github.com/anthropics/mcpb) for macOS:

1. Copy `packaging/workspace.example.json` to `workspace.json` and fill in the space id and the Firebase API key. This file is git-ignored and is baked into the bundle.
2. Run `bun run pack`.
3. Share `dist/release/`: `gather.mcpb` plus `Install.html`.

Users open `Install.html`, drag the **Gather token** bookmarklet to their bookmarks bar, click it on `app.v2.gather.town` to get their token, then double-click `gather.mcpb` and paste the token. It is stored in the macOS keychain.

Only Apple silicon is built by default. Set `GATHER_TARGETS=bun-darwin-arm64,bun-darwin-x64` to add Intel Macs, with a Bun release that supports cross-compiling.

claude.ai on the web and on mobile only accepts remote MCP servers over HTTPS, so this local server cannot be used there.

## Tools

| Tool | Description |
|---|---|
| `gather_whoami` | Connected account and space |
| `gather_list_channels` | Conversations sorted by activity; `kind`: `all`, `channels`, `dms`, `meetings`; `search` |
| `gather_read_messages` | Channel, direct message or thread (`threadParentId`); history with `pages` or `cursor`; filters `last`, `since`, `contains` |
| `gather_send_message` | Message, direct message or thread reply; `attachments` from local paths or URLs (10 max, 25 MB each) |
| `gather_react` | Add or remove a reaction (`+1`, `eyes`, `check_mark_button`...) |
| `gather_people` | People of the space (name, role, online, time zone), read live |
| `gather_get` | Raw read-only GET on the space API |

## Limitations

- Cannot start a new direct message, only write in one that already exists.
- Cannot edit or delete messages.
- No global search: search runs per channel.

## Gather API notes

Base URL: `https://api.v2.gather.town/api/v2/spaces/<spaceId>/`. Responses are msgpack with two extension types: `1` is a date in milliseconds, `4` is `null`.

| Call | Notes |
|---|---|
| `GET users/me` | Connected account (JSON) |
| `GET chat/channels` | `ChatChannel` (`Public`, `Private`, `DirectMessage`, `Meeting`) and `ChatChannelMember` |
| `GET chat/channels/<id>/messages` | 100 main-feed messages, with `ChatMessageReaction`, `UserFile`, `ChatMention` and `cursors` |
| `...messages?previousCursorId=<cursor>` | Older page |
| `...messages?threadParentId=<id>` | Thread replies |
| `POST chat/channels/<id>/messages` | `{ message, threadParentId?, files? }` |
| `POST chat/chats/files` | Multipart upload (`fileName`, `type=ChatAttachment`, `file`), returns `{ id }` |
| `POST` / `DELETE .../messages/<id>/reactions` | `{ code }` |

No REST route lists the members of a space. The web app gets them from the realtime gateway, which `src/roster.ts` reads once and then closes:

1. Open `wss://game-router.v2.gather.town/gather-game-v2?spaceId=<spaceId>&authUserId=<Firebase uid>`.
2. Send msgpack messages `{ type: "Authenticate", credential: { type: "JWT", jwt } }`, `{ type: "ConnectToSpace", spaceId }` and `{ type: "Subscribe" }`.
3. Read the `FullStateChunk` messages (`chunkConfig.totalChunks`) and keep the `addmodel` patches of model `SpaceUser`.

## Development

| Command | Description |
|---|---|
| `bun run verify` | Type check, then tests |
| `bun run check` | `tsc --noEmit` with every strict flag (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`...) |
| `bun test` | Unit tests |
| `bun run build` | Standalone binary in `dist/gather-mcp` |
| `bun run pack` | Claude Desktop extension in `dist/release` |
| `bun run probe` | Read-only smoke test against a real account, using `.env` |

Every API response goes through a zod schema (`src/schema.ts`). Ids are branded (`SpaceId`, `ChannelId`, `MessageId`, `SpaceUserId`, `CursorId`) and errors are typed (`GatherError.kind`: `auth`, `http`, `network`, `decode`).

`.env` example for `bun run probe`:

```sh
GATHER_REFRESH_TOKEN=<token>
GATHER_FIREBASE_API_KEY=<api key>
GATHER_SPACE_ID=<space id>
```
