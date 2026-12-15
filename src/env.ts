import { z } from 'zod';

const required = (name: string, hint: string) =>
  z.string({ error: `${name} is missing: ${hint}` }).trim().min(1, `${name} is empty: ${hint}`);

const Env = z.object({
  GATHER_REFRESH_TOKEN: required('GATHER_REFRESH_TOKEN', 'your Firebase refresh token from app.v2.gather.town (see the README)'),
  GATHER_FIREBASE_API_KEY: required('GATHER_FIREBASE_API_KEY', 'the Firebase web API key of app.v2.gather.town (see the README)'),
  GATHER_SPACE_ID: required('GATHER_SPACE_ID', 'the space UUID shown in the app.v2.gather.town URL'),
});
export type Env = z.infer<typeof Env>;

export function readEnv(source: Readonly<Record<string, string | undefined>> = Bun.env): Env {
  const parsed = Env.safeParse(source);
  if (parsed.success) return parsed.data;
  throw new Error(parsed.error.issues.map((issue) => issue.message).join('\n'));
}
