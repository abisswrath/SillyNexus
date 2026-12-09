import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { DEFAULT_PROMPTS } from '../src/core/defaults.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { runLab } from '../scripts/lab.ts';

const PASS = 'synthetic-cli-passphrase';
let dir = '';
let app: Server;
let upstream: Server;
let base = '';
let upstreamUrl = '';
let out: string[] = [];
let lastBody: Record<string, unknown> | null = null;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn019cli-'));
  out = [];
  upstream = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { messages?: Array<{ role: string; content: string }> };
      lastBody = body as Record<string, unknown>;
      const latest = body.messages?.[body.messages.length - 1];
      const message = { role: 'assistant', content: 'The lamp flickers as night settles.', reasoning_content: 'Synthetic reasoning marker.' };
      res.setHeader('content-type', 'application/json');
      const priced = typeof latest?.content === 'string' && latest.content.includes('Priced:') ? { x_nanogpt_pricing: { costUsd: 0.0123, currency: 'USD' } } : {};
      res.end(JSON.stringify({ id: 'u', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10 }, ...priced }));
    });
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
  app = createApp({ distDir: 'dist', dataDir: dir, passphrase: PASS, serverApiKey: 'sk-synthetic-secret', serverKeyHosts: ['127.0.0.1'], upstreamTimeoutMs: 5000 });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterEach(async () => {
  app.close();
  upstream.close();
  await rm(dir, { recursive: true, force: true });
});

const run = (...argv: string[]) => runLab(argv, { base, passphrase: PASS, upstream: upstreamUrl, out: (l) => out.push(l) });

describe('SN-019 CLI', () => {
  it('creates, plays a narration turn and shows a complete transcript', async () => {
    expect(await run('new', '--title', 'CLI story', '--premise', 'A quiet harbour.')).toBe(0);
    const created = /created (\S+)/.exec(out.join('\n'))?.[1];
    expect(created).toBeTruthy();
    expect(await run('set', created!, '--stream', 'off')).toBe(0);
    const file = join(dir, 'dice.story.json');
    await writeFile(file, JSON.stringify({ format: 'sillynexus.story', version: 2, story: { title: 'CLI dice', premise: 'A quiet harbour.', } }));
    out = [];
    expect(await run('import', file)).toBe(0);
    const id = /imported (\S+)/.exec(out.join('\n'))?.[1];
    expect(id).toBeTruthy();
    out = [];
    expect(await run('turn', id!, 'Try the rusted lock')).toBe(0);
    expect(out.join('\n')).toContain('lamp flickers');
    expect(lastBody && 'tools' in lastBody).toBe(false);
    out = [];
    expect(await run('show', id!)).toBe(0);
    const text = out.join('\n');
    for (const needle of ['Try the rusted lock', 'Synthetic reasoning marker.', 'The lamp flickers as night settles.']) expect(text).toContain(needle);
    out = [];
    expect(await run('log', id!)).toBe(0);
    expect(out.join('\n')).toContain('"cli"');
    expect((await readdir(join(dir, 'lab', id!, 'captures'))).length).toBeGreaterThan(0);
    expect(await readFile(join(dir, 'lab', id!, 'log.jsonl'), 'utf8')).not.toContain('sk-synthetic-secret');
  });

  it('fills a prompt missing from an older stored story with the default', async () => {
    expect(await run('new', '--title', 'Old story', '--premise', 'A quiet harbour.')).toBe(0);
    const id = /created (\S+)/.exec(out.join('\n'))?.[1]!;
    const file = join(dir, 'lab', id, 'story.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { story: { prompts: Record<string, string> } };
    expect(stored.story.prompts.summaryHigh).toBeTruthy();
    delete stored.story.prompts.summaryHigh;
    await writeFile(file, JSON.stringify(stored));
    out.length = 0;
    expect(await run('set', id, '--stream', 'off')).toBe(0);
    const after = JSON.parse(await readFile(file, 'utf8')) as { story: { id: string; prompts: Record<string, string> } };
    expect(after.story.prompts.summaryHigh).toBe(DEFAULT_PROMPTS.summaryHigh);
    expect(after.story.id).toBe(id);
  });

  it("reports each turn's own cost after an earlier turn without one", async () => {
    expect(await run('new', '--title', 'Priced story', '--premise', 'A quiet harbour.')).toBe(0);
    const id = /created (\S+)/.exec(out.join('\n'))?.[1]!;
    out = [];
    expect(await run('turn', id, 'Wait by the lamp')).toBe(0);
    expect(out.join('\n')).toContain('cost: unknown');
    out = [];
    expect(await run('turn', id, 'Priced: walk to the pier')).toBe(0);
    expect(out.join('\n')).toContain('cost: $0.0123');
  });

  it('sets and clears the temperature sent with the story', async () => {
    expect(await run('new', '--title', 'Warm story', '--premise', 'A quiet harbour.')).toBe(0);
    const id = /created (\S+)/.exec(out.join('\n'))?.[1]!;
    expect(await run('set', id, '--temperature', '0.7')).toBe(0);
    expect(await run('turn', id, 'Wait by the lamp')).toBe(0);
    expect(lastBody?.temperature).toBe(0.7);
    expect(await run('set', id, '--temperature', '3')).toBe(1);
    expect(await run('set', id, '--temperature', 'default')).toBe(0);
    expect(await run('turn', id, 'Walk to the pier')).toBe(0);
    expect(lastBody && 'temperature' in lastBody).toBe(false);
  });

  it('fails cleanly on a wrong passphrase and unknown command', async () => {
    expect(await runLab(['list'], { base, passphrase: 'wrong', out: (l) => out.push(l) })).toBe(1);
    expect(out.join('\n')).toContain('Sign-in failed');
    out = [];
    expect(await run('bogus')).toBe(1);
  });
});
