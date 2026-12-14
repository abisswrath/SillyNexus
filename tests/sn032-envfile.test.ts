import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEnvValue, resolveEnvFile, writeEnvKey } from '../server/envfile.ts';

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'sn032-env-'));
}

test('concurrent writes of different keys all survive, with unrelated variables kept', async () => {
  const dir = await tmp();
  try {
    const file = join(dir, '.env.local');
    await writeFile(file, 'KEEP=1\n');
    const names = Array.from({ length: 20 }, (_, i) => `K_${i}`);
    await Promise.all(names.map((n, i) => writeEnvKey(file, n, `v${i}`)));
    const text = await readFile(file, 'utf8');
    for (const [i, n] of names.entries()) assert.ok(text.includes(`${n}=v${i}\n`), n);
    assert.ok(text.includes('KEEP=1\n'));
    assert.deepEqual(await readdir(dir), ['.env.local']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replacement and removal touch only the named key', async () => {
  const dir = await tmp();
  try {
    const file = join(dir, '.env.local');
    await writeFile(file, 'A=1\nB=2\n');
    await Promise.all([writeEnvKey(file, 'A', '9'), writeEnvKey(file, 'B', undefined), writeEnvKey(file, 'C', '3')]);
    const lines = (await readFile(file, 'utf8')).trim().split('\n').sort();
    assert.deepEqual(lines, ['A=9', 'C=3']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('queue recovers after a failed write and leaves no temp files', async () => {
  const dir = await tmp();
  try {
    const bad = join(dir, 'missing-dir', '.env.local');
    await assert.rejects(writeEnvKey(bad, 'A', '1'));
    await assert.rejects(writeEnvKey(bad, 'bad name', '1'));
    const file = join(dir, '.env.local');
    await mkdir(join(dir, 'x'));
    await writeEnvKey(file, 'A', '1');
    assert.equal(await readFile(file, 'utf8'), 'A=1\n');
    assert.deepEqual((await readdir(dir)).sort(), ['.env.local', 'x']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveEnvFile and readEnvValue honor SILLYNEXUS_ENV_FILE and process env precedence', async () => {
  const dir = await tmp();
  try {
    assert.equal(resolveEnvFile({}), '.env.local');
    assert.equal(resolveEnvFile({ SILLYNEXUS_ENV_FILE: ' /data/.env.local ' }), '/data/.env.local');
    const file = join(dir, 'custom.env');
    await writeFile(file, 'NANOGPT_API_KEY="from-file"\nSILLYNEXUS_DATA_DIR=/data\n');
    assert.equal(readEnvValue(file, 'NANOGPT_API_KEY', {}), 'from-file');
    assert.equal(readEnvValue(file, 'NANOGPT_API_KEY', { NANOGPT_API_KEY: 'from-env' }), 'from-env');
    assert.equal(readEnvValue(file, 'SILLYNEXUS_DATA_DIR', {}), '/data');
    assert.equal(readEnvValue(file, 'MISSING_KEY', {}), undefined);
    assert.equal(readEnvValue(file, 'invalid-name', {}), undefined);
    assert.equal(readEnvValue(join(dir, 'absent.env'), 'NANOGPT_API_KEY', {}), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
