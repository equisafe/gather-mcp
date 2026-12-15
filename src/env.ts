import { z } from 'zod';

const People = z.record(z.string().min(1), z.string().min(1));

const safeJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

const required = (name: string, hint: string) =>
  z.string({ error: `${name} is missing: ${hint}` }).trim().min(1, `${name} is empty: ${hint}`);

const Env = z.object({
  GATHER_REFRESH_TOKEN: required('GATHER_REFRESH_TOKEN', 'your Firebase refresh token from app.v2.gather.town (see the README)'),
  GATHER_FIREBASE_API_KEY: required('GATHER_FIREBASE_API_KEY', 'the Firebase web API key of app.v2.gather.town (see the README)'),
  GATHER_SPACE_ID: required('GATHER_SPACE_ID', 'the space UUID shown in the app.v2.gather.town URL'),
  GATHER_PEOPLE: z
    .string()
    .optional()
    .transform((raw, context): Readonly<Record<string, string>> => {
      if (raw === undefined || raw.trim() === '') return {};
      const parsed = People.safeParse(safeJson(raw));
      if (parsed.success) return parsed.data;
      context.addIssue({ code: 'custom', message: 'GATHER_PEOPLE must be a JSON object {"<spaceUserId>": "Name"}' });
      return z.NEVER;
    }),
});
export type Env = z.infer<typeof Env>;

export function readEnv(source: Readonly<Record<string, string | undefined>> = Bun.env): Env {
  const parsed = Env.safeParse(source);
  if (parsed.success) return parsed.data;
  throw new Error(parsed.error.issues.map((issue) => issue.message).join('\n'));
}
