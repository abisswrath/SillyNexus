import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import type { Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const NO_BODY = new Set([204, 205, 304]);

function decoder(encoding: string | undefined): Transform | null | 'unsupported' {
  const e = (encoding ?? '').trim().toLowerCase();
  if (!e || e === 'identity') return null;
  if (e === 'gzip' || e === 'x-gzip') return createGunzip();
  if (e === 'deflate') return createInflate();
  if (e === 'br') return createBrotliDecompress();
  return 'unsupported';
}

/**
 * POST to the provider over node:http(s). Unlike fetch, there is no built-in 300 s headers/body timeout (undici),
 * so how long a generation may take is decided only by the app's own opt-in watchdog. Redirects are never followed.
 * Aborting the signal destroys the socket, which releases the upstream connection.
 */
export function upstreamPost(url: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(target, {
      method: 'POST',
      headers: { ...headers, 'accept-encoding': 'identity', 'content-length': String(Buffer.byteLength(body)) },
      signal,
      timeout: 0,
    }, (res: IncomingMessage) => {
      const out = new Headers();
      for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
        try { out.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!); } catch { /* skip an invalid header */ }
      }
      const status = res.statusCode ?? 502;
      if (NO_BODY.has(status) || status < 200) {
        res.resume();
        resolve(new Response(null, { status: status < 200 ? 502 : status, headers: out }));
        return;
      }
      const dec = decoder(res.headers['content-encoding']);
      if (dec === 'unsupported') {
        res.destroy();
        reject(new Error('The provider used an unsupported content encoding.'));
        return;
      }
      let source: Readable = res;
      if (dec) {
        res.on('error', (e) => dec.destroy(e));
        dec.on('close', () => res.destroy());
        source = res.pipe(dec);
        out.delete('content-encoding');
        out.delete('content-length');
      }
      resolve(new Response(Readable.toWeb(source) as ReadableStream<Uint8Array>, { status, headers: out }));
    });
    req.once('error', reject);
    req.end(body);
  });
}
