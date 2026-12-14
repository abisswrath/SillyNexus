import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SERVER_ENTRY = join(ROOT, 'server', 'index.ts');
const dirs: string[] = [];
const procs: ChildProcess[] = [];

afterEach(async () => {
  for (const p of procs.splice(0)) {
    if (p.exitCode === null && p.signalCode === null) {
      const done = new Promise<void>((r) => p.once('exit', () => r()));
      p.kill();
      await done;
    }
  }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function startServer(cwd: string, env: Record<string, string>): Promise<{ proc: ChildProcess; origin: string }> {
  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(proc);
  let stdout = '';
  let stderr = '';
  proc.stderr?.setEncoding('utf8');
  proc.stderr?.on('data', (c: string) => { stderr += c; });
  const origin = await new Promise<string>((resolveOrigin, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timeout.\nstdout:\n${stdout}\nstderr:\n${stderr}`)), 15_000);
    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (c: string) => {
      stdout += c;
      const m = /listening on (http:\/\/[^\s]+)/.exec(stdout);
      if (m?.[1]) {
        clearTimeout(timer);
        resolveOrigin(m[1]);
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (${code}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });
  return { proc, origin };
}

async function stopServer(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const done = new Promise<void>((r) => proc.once('exit', () => r()));
  proc.kill('SIGTERM');
  await done;
}

describe('Docker deployment configuration & persistence', () => {
  it('persists API keys and stories inside custom SILLYNEXUS_DATA_DIR and SILLYNEXUS_ENV_FILE across restarts', async () => {
    const work = await mkdtemp(join(tmpdir(), 'sn-docker-work-'));
    const dataDir = await mkdtemp(join(tmpdir(), 'sn-docker-data-'));
    dirs.push(work, dataDir);
    await mkdir(join(work, 'dist'), { recursive: true });
    await writeFile(join(work, 'dist', 'index.html'), '<!doctype html><div id="root"></div>');
    await writeFile(join(work, 'package.json'), JSON.stringify({ name: 'sillynexus', version: '0.10.0', type: 'module' }));

    const envFile = join(dataDir, '.env.local');
    const sharedEnv = {
      PORT: '0',
      SILLYNEXUS_HOST: '127.0.0.1',
      SILLYNEXUS_DATA_DIR: dataDir,
      SILLYNEXUS_ENV_FILE: envFile,
      SILLYNEXUS_TLS_DIR: join(dataDir, '.tls'),
      SILLYNEXUS_PASSPHRASE: 'docker-test-passphrase',
      SILLYNEXUS_DOCKER: '1',
      SILLYNEXUS_UPDATES: 'off',
      NANOGPT_API_KEY: '',
      OPENROUTER_API_KEY: '',
      OPENROUTER_MANAGEMENT_KEY: '',
      CUSTOM_API_KEY: '',
      CUSTOM_BASE_URL: '',
    };

    const first = await startServer(work, sharedEnv);
    const h1 = await (await fetch(`${first.origin}/api/health`)).json() as Record<string, unknown>;
    expect(h1).toEqual({ ok: true, auth: 'required', session: false });

    const login1 = await fetch(`${first.origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: first.origin },
      body: JSON.stringify({ passphrase: sharedEnv.SILLYNEXUS_PASSPHRASE }),
    });
    expect(login1.status).toBe(200);
    const cookie1 = (login1.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const h1Authed = await (await fetch(`${first.origin}/api/health`, { headers: { origin: first.origin, cookie: cookie1 } })).json() as Record<string, unknown>;
    expect(h1Authed).toMatchObject({ ok: true, version: '0.10.0', auth: 'required', session: true, serverKey: false, updates: false });

    const putKey = await fetch(`${first.origin}/api/server-key`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: first.origin, cookie: cookie1 },
      body: JSON.stringify({ apiKey: 'sk-docker-persist-123456' }),
    });
    expect(putKey.status).toBe(200);
    expect(existsSync(envFile)).toBe(true);
    expect(existsSync(join(work, '.env.local'))).toBe(false);
    expect(await readFile(envFile, 'utf8')).toContain('NANOGPT_API_KEY=sk-docker-persist-123456');

    const putStory = await fetch(`${first.origin}/api/plain-stories/docker-persist-1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: first.origin, cookie: cookie1 },
      body: JSON.stringify({ story: { id: 'docker-persist-1', title: 'Persisted', createdAt: 1, updatedAt: 1, turns: [] } }),
    });
    expect(putStory.status).toBe(200);

    await stopServer(first.proc);

    // Recreate server pointing at the same persistent volume folder.
    const second = await startServer(work, sharedEnv);
    const h2 = await (await fetch(`${second.origin}/api/health`)).json() as Record<string, unknown>;
    expect(h2).toEqual({ ok: true, auth: 'required', session: false });

    const login2 = await fetch(`${second.origin}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: second.origin },
      body: JSON.stringify({ passphrase: sharedEnv.SILLYNEXUS_PASSPHRASE }),
    });
    expect(login2.status).toBe(200);
    const cookie2 = (login2.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const h2Authed = await (await fetch(`${second.origin}/api/health`, { headers: { origin: second.origin, cookie: cookie2 } })).json() as Record<string, unknown>;
    expect(h2Authed).toMatchObject({ ok: true, session: true, serverKey: true });

    const list = await (await fetch(`${second.origin}/api/plain-stories`, { headers: { origin: second.origin, cookie: cookie2 } })).json() as {
      ok: boolean;
      stories: Array<{ id: string }>;
    };
    expect(list.ok).toBe(true);
    expect(list.stories.some((s) => s.id === 'docker-persist-1')).toBe(true);
    await stopServer(second.proc);
  }, 30_000);

  it('ships valid Docker packaging & release workflow invariants', async () => {
    const dockerfile = await readFile(join(ROOT, 'Dockerfile'), 'utf8');
    const dockerignore = await readFile(join(ROOT, '.dockerignore'), 'utf8');
    const compose = await readFile(join(ROOT, 'docker-compose.yml'), 'utf8');
    const workflow = await readFile(join(ROOT, '.github', 'workflows', 'docker-publish.yml'), 'utf8');

    expect(dockerfile).toContain('FROM --platform=$BUILDPLATFORM node:24-slim AS builder');
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('SILLYNEXUS_ENV_FILE=/data/.env.local');
    expect(dockerfile).toContain('SILLYNEXUS_DATA_DIR=/data');
    expect(dockerfile).toContain('SILLYNEXUS_DOCKER=1');
    expect(dockerfile).toContain('HEALTHCHECK');
    expect(dockerfile).toContain('CMD ["node", "server/index.ts"]');

    expect(dockerignore).toContain('!public/story-authoring/example-package.zip');

    expect(compose).toContain('image: ghcr.io/abisswrath/sillynexus:latest');
    expect(compose).not.toMatch(/^\s*build:/m);
    expect(compose).toContain('127.0.0.1:5173:5173');
    expect(compose).toContain(':/data');

    expect(workflow).toContain('release:');
    expect(workflow).toContain('types: [published]');
    expect(workflow).toContain('platforms: linux/amd64,linux/arm64');
    expect(workflow).toContain('ghcr.io');
  });
});
