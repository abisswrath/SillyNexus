// Detects that the server now serves a newer build than the one running in this tab, so an old tab never
// keeps using retired code (for example an import button that predates story packages).

const ENTRY_RE = /<script\b[^>]*\bsrc="([^"]*\/assets\/index-[\w-]+\.js)"/i;

/** The entry module path in a built index.html ("/assets/index-AbC123.js"), or null for development or unexpected HTML. */
export function entryFromHtml(html: string): string | null {
  const m = ENTRY_RE.exec(html);
  return m ? new URL(m[1]!, 'http://local').pathname : null;
}

/** The entry module this tab is running, or null when it is not a production build. */
export function runningEntry(doc: Document = document): string | null {
  const s = doc.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return s ? new URL(s.src, doc.baseURI).pathname : null;
}

/** The entry module of the index the server serves now (never from the HTTP cache). */
export async function servedEntry(fetcher: typeof fetch = fetch): Promise<string | null> {
  const res = await fetcher('/', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'text/html' } });
  if (!res.ok) return null;
  return entryFromHtml(await res.text());
}
