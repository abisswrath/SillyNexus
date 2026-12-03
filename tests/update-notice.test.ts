import { describe, expect, it } from 'vitest';
import { entryFromHtml, runningEntry, servedEntry } from '../src/core/appUpdate.ts';

const built = (name: string) => `<!doctype html><html><head><script type="module" crossorigin src="/assets/${name}"></script><link rel="stylesheet" crossorigin href="/assets/index-a.css"></head><body><div id="root"></div></body></html>`;

describe('new version notice', () => {
  it('reads the entry module of a built index, and nothing from a development index', () => {
    expect(entryFromHtml(built('index-BCA6JEQu.js'))).toBe('/assets/index-BCA6JEQu.js');
    expect(entryFromHtml(built('index-B_x-9.js'))).toBe('/assets/index-B_x-9.js');
    expect(entryFromHtml('<script type="module" src="./assets/index-Q1.js"></script>')).toBe('/assets/index-Q1.js');
    expect(entryFromHtml('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
    expect(entryFromHtml('<script src="/assets/storyImport-Fu35V3xe.js"></script>')).toBeNull();
    expect(entryFromHtml('')).toBeNull();
  });

  it('reads the running entry from the page and ignores a development page', () => {
    const doc = (src: string | null) => ({
      baseURI: 'https://my-pc.example:8443/',
      querySelector: () => (src ? { src: new URL(src, 'https://my-pc.example:8443/').href } : null),
    }) as unknown as Document;
    expect(runningEntry(doc('/assets/index-BCA6JEQu.js'))).toBe('/assets/index-BCA6JEQu.js');
    expect(runningEntry(doc(null))).toBeNull();
  });

  it('asks the server for its index without the HTTP cache, and treats failures as unknown', async () => {
    const calls: RequestInit[] = [];
    const fake = (status: number, body: string) => (async (_url: unknown, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response(body, { status });
    }) as unknown as typeof fetch;
    expect(await servedEntry(fake(200, built('index-NEW1.js')))).toBe('/assets/index-NEW1.js');
    expect(calls[0]?.cache).toBe('no-store');
    expect(await servedEntry(fake(503, built('index-NEW1.js')))).toBeNull();
    expect(await servedEntry(fake(200, '<p>not the app</p>'))).toBeNull();
  });
});
