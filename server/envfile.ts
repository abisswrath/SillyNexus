import { randomBytes } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const queues = new Map<string, Promise<unknown>>();

/** Sets (or removes, with undefined) one KEY=value line in an env file, keeping every other line.
 * The whole read/modify/atomic-replace transaction is serialized per resolved file. */
export function writeEnvKey(file: string, name: string, value: string | undefined): Promise<void> {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return Promise.reject(new Error('Invalid variable name.'));
  if (value !== undefined && /[\r\n]/.test(value)) return Promise.reject(new Error('Value must be a single line.'));
  const key = resolve(file);
  const run = async (): Promise<void> => {
    let text = '';
    try {
      text = await readFile(key, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const lines = text ? text.split(/\r?\n/) : [];
    const kept = lines.filter((l) => !new RegExp(`^\\s*${name}\\s*=`).test(l));
    while (kept.length && kept[kept.length - 1] === '') kept.pop();
    if (value !== undefined) kept.unshift(`${name}=${value}`);
    const tmp = `${key}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, kept.length ? kept.join('\n') + '\n' : '', { encoding: 'utf8', mode: 0o600 });
      await rename(tmp, key);
    } catch (e) {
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