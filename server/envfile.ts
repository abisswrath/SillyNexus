import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';

const queues = new Map<string, Promise<unknown>>();

/** Resolves the env file path (defaults to `.env.local` in cwd; Docker overrides to `/data/.env.local`). */
export function resolveEnvFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.SILLYNEXUS_ENV_FILE?.trim() || '.env.local';
}

/** Reads a setting from `env` first, then falls back to `file` (e.g. `.env.local`). */
export function readEnvValue(file: string, name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return undefined;
  const fromEnv = env[name]?.trim();
  if (fromEnv) return fromEnv;
  if (!existsSync(file)) return undefined;
  const re = new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`);
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = re.exec(line);
    if (m?.[1]) return m[1].replace(/^(['"])(.*)\1$/, '$2') || undefined;
  }
  return undefined;
}

/** Sets (or removes, with undefined) multiple KEY=value lines in one serialized, atomic, fsynced transaction. */
export function writeEnvKeys(file: string, entries: ReadonlyArray<readonly [string, string | undefined]>): Promise<void> {
  for (const [name, value] of entries) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return Promise.reject(new Error('Invalid variable name.'));
    if (value !== undefined && /[\r\n]/.test(value)) return Promise.reject(new Error('Value must be a single line.'));
  }
  const key = resolve(file);
  const run = async (): Promise<void> => {
    let text = '';
    try {
      text = await readFile(key, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const lines = text ? text.split(/\r?\n/) : [];
    const names = new Set(entries.map(([n]) => n));
    const kept = lines.filter((l) => {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=/.exec(l);
      return !m || !names.has(m[1]!);
    });
    while (kept.length && kept[kept.length - 1] === '') kept.pop();
    const added: string[] = [];
    for (const [name, value] of entries) {
      if (value !== undefined) added.push(`${name}=${value}`);
    }
    const out = [...added, ...kept];
    const tmp = `${key}.${randomBytes(6).toString('hex')}.tmp`;
    let fh: Awaited<ReturnType<typeof open>> | null = null;
    try {
      fh = await open(tmp, 'wx', 0o600);
      await fh.writeFile(out.length ? out.join('\n') + '\n' : '', 'utf8');
      await fh.sync();
      await fh.close();
      fh = null;
      await rename(tmp, key);
    } catch (e) {
      if (fh) await fh.close().catch(() => undefined);
      await unlink(tmp).catch(() => undefined);
      throw e;
    }
  };
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(run);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}

/** Sets (or removes, with undefined) one KEY=value line in an env file, keeping every other line.
 * The whole read/modify/atomic-replace transaction is serialized per resolved file. */
export function writeEnvKey(file: string, name: string, value: string | undefined): Promise<void> {
  return writeEnvKeys(file, [[name, value]]);
}