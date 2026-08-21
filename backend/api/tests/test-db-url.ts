import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Tests run against an isolated "mariox_test" schema in the same PostgreSQL
// database, so they never touch development data in the public schema.
//
// The connection details are derived from backend/api/.env rather than being
// hardcoded here — that way rotating the database password only has to happen
// in one place. Set TEST_DATABASE_URL to override entirely (e.g. in CI).

/** Minimal .env reader: KEY=value, optional quotes, # comments ignored. */
function readEnvFile(): Record<string, string> {
  try {
    const raw = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8');
    const out: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match || line.trim().startsWith('#')) continue;
      out[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
    return out;
  } catch {
    return {};
  }
}

/** Expands ${DB_USER}-style references, the way Prisma reads the same file. */
function expand(value: string, env: Record<string, string>): string {
  return value.replace(
    /\$\{([A-Za-z0-9_]+)\}/g,
    (_, key: string) => env[key] ?? process.env[key] ?? '',
  );
}

function deriveTestUrl(): string | null {
  const env = readEnvFile();
  const raw = env.DATABASE_URL ?? process.env.DATABASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(expand(raw, env));
    url.searchParams.set('schema', 'mariox_test');
    return url.toString();
  } catch {
    return null;
  }
}

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  deriveTestUrl() ??
  'postgresql://postgres:admin@localhost:5432/marioxos?schema=mariox_test';
