#!/usr/bin/env bun
import { $ } from 'bun';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const root = join(import.meta.dir, '..');
const stage = join(root, 'dist', 'mcpb');
const server = join(stage, 'server');
const release = join(root, 'dist', 'release');
const targets = (Bun.env['GATHER_TARGETS'] ?? 'bun-darwin-arm64').split(',').filter(Boolean);

const Workspace = z.object({
  spaceId: z.string().min(1),
  firebaseApiKey: z.string().min(1),
  people: z.record(z.string().min(1), z.string().min(1)).default({}),
});
const workspaceFile = Bun.file(join(root, 'workspace.json'));
if (!(await workspaceFile.exists()))
  throw new Error('workspace.json is missing: copy packaging/workspace.example.json to workspace.json and fill it in');
const workspace = Workspace.parse(await workspaceFile.json());

const Manifest = z.looseObject({
  server: z.looseObject({ mcp_config: z.looseObject({ env: z.record(z.string(), z.string()) }) }),
});
const manifest = Manifest.parse(await Bun.file(join(root, 'packaging', 'manifest.json')).json());
const { version } = z.object({ version: z.string() }).parse(await Bun.file(join(root, 'package.json')).json());

await rm(stage, { recursive: true, force: true });
await rm(release, { recursive: true, force: true });
await mkdir(server, { recursive: true });
await mkdir(release, { recursive: true });

for (const target of targets) {
  const outfile = join(server, `gather-mcp-${target.replace('bun-', '')}`);
  await $`bun build ${join(root, 'src', 'index.ts')} --compile --minify --target=${target} --outfile ${outfile}`.quiet();
  console.log(`${target}: ${(Bun.file(outfile).size / 1024 / 1024).toFixed(1)} MB`);
}

await Bun.write(join(server, 'launch.sh'), Bun.file(join(root, 'packaging', 'launch.sh')));
await $`chmod +x ${join(server, 'launch.sh')}`;
await Bun.write(join(stage, 'icon.png'), Bun.file(join(root, 'packaging', 'icon.png')));
await Bun.write(
  join(stage, 'manifest.json'),
  `${JSON.stringify(
    {
      ...manifest,
      version,
      server: {
        ...manifest.server,
        mcp_config: {
          ...manifest.server.mcp_config,
          env: {
            ...manifest.server.mcp_config.env,
            GATHER_SPACE_ID: workspace.spaceId,
            GATHER_FIREBASE_API_KEY: workspace.firebaseApiKey,
            GATHER_PEOPLE: JSON.stringify(workspace.people),
          },
        },
      },
    },
    null,
    2,
  )}\n`,
);

const bundle = join(release, 'gather.mcpb');
await $`bun x @anthropic-ai/mcpb validate ${join(stage, 'manifest.json')}`.quiet();
await $`bun x @anthropic-ai/mcpb pack ${stage} ${bundle}`.quiet();
await Bun.write(join(release, 'Install.html'), Bun.file(join(root, 'packaging', 'Install.html')));

console.log(`\n${bundle}: ${(Bun.file(bundle).size / 1024 / 1024).toFixed(1)} MB`);
console.log(`Share the folder ${release}`);
