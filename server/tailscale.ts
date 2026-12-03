// Tailscale helpers: find the CLI, read its status and publish SillyNexus on the tailnet with `tailscale serve`.
// Only fixed arguments are ever passed. Serve ports that already publish something else are never touched.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const SERVE_PORTS = [443, 8443, 10000] as const;
export type ServePort = (typeof SERVE_PORTS)[number];

export type RunResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean };
export type Runner = (args: string[], timeoutMs: number) => Promise<RunResult>;

export function findTailscale(): string | null {
  const candidates = process.platform === 'win32'
    ? [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
    : process.platform === 'darwin'
      ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']
      : ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'];
  return candidates.find((p) => existsSync(p)) ?? null;
}

export function cliRunner(bin: string): Runner {
  return (args, timeoutMs) => new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout: String(stdout), stderr: String(stderr), timedOut: !!e?.killed });
    });
  });
}

export interface TailscaleInfo {
  installed: boolean;
  /** Running, NeedsLogin, Stopped, NoState… as Tailscale reports it. */
  state: string | null;
  /** This computer's MagicDNS name, without the trailing dot. */
  dnsName: string | null;
  /** HTTPS certificates are enabled for the tailnet (needed by `tailscale serve`). */
  https: boolean;
  /** The serve port that already publishes this SillyNexus, if any. */
  servedOn: ServePort | null;
  /** Serve ports that publish something else; never replaced. */
  busy: ServePort[];
}

const NOT_INSTALLED: TailscaleInfo = { installed: false, state: null, dnsName: null, https: false, servedOn: null, busy: [] };

/** What `tailscale serve status --json` says about each serve port, relative to this app's local port. */
export function parseServe(json: unknown, dnsName: string, appPort: number): { servedOn: ServePort | null; busy: ServePort[] } {
  const r = (json && typeof json === 'object' ? json : {}) as { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> };
  let servedOn: ServePort | null = null;
  const busy: ServePort[] = [];
  const ours = new Set([`http://127.0.0.1:${appPort}`, `http://localhost:${appPort}`, `127.0.0.1:${appPort}`, `localhost:${appPort}`, String(appPort)]);
  for (const p of SERVE_PORTS) {
    if (!r.TCP?.[String(p)]) continue;
    const proxy = r.Web?.[`${dnsName}:${p}`]?.Handlers?.['/']?.Proxy?.replace(/\/$/, '');
    if (proxy && ours.has(proxy) && servedOn === null) servedOn = p;
    else busy.push(p);
  }
  return { servedOn, busy };
}

export async function tailscaleInfo(run: Runner | null, appPort: number): Promise<TailscaleInfo> {
  if (!run) return NOT_INSTALLED;
  const st = await run(['status', '--json'], 8000);
  let j: { BackendState?: unknown; Self?: { DNSName?: unknown }; CertDomains?: unknown } = {};
  try { j = JSON.parse(st.stdout); } catch { /* not running: status may print text */ }
  const state = typeof j.BackendState === 'string' ? j.BackendState : st.timedOut ? 'NoResponse' : 'Stopped';
  const dnsName = typeof j.Self?.DNSName === 'string' && j.Self.DNSName ? j.Self.DNSName.replace(/\.$/, '').toLowerCase() : null;
  const https = Array.isArray(j.CertDomains) && j.CertDomains.length > 0;
  let serve: { servedOn: ServePort | null; busy: ServePort[] } = { servedOn: null, busy: [] };
  if (state === 'Running' && dnsName) {
    const s = await run(['serve', 'status', '--json'], 8000);
    try { serve = parseServe(JSON.parse(s.stdout || '{}'), dnsName, appPort); } catch { /* older CLI: assume nothing is served */ }
  }
  return { installed: true, state, dnsName, https, ...serve };
}

/** The first serve port that is free, or already ours. */
export function pickServePort(info: TailscaleInfo): ServePort | null {
  return info.servedOn ?? SERVE_PORTS.find((p) => !info.busy.includes(p)) ?? null;
}

export type ServeResult = { ok: true; port: ServePort } | { ok: false; message: string; enableUrl?: string };

/** Publishes http://127.0.0.1:<appPort> on https://<name>:<port> inside the tailnet. */
export async function serveOnTailnet(run: Runner, appPort: number, port: ServePort): Promise<ServeResult> {
  const r = await run(['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${appPort}`], 20_000);
  const out = `${r.stdout}\n${r.stderr}`;
  // When Serve is not enabled for the tailnet yet, the CLI prints a link and waits for it.
  const enableUrl = /https:\/\/login\.tailscale\.com\/\S+/.exec(out)?.[0];
  if (r.code === 0 && !r.timedOut) return { ok: true, port };
  if (enableUrl) return { ok: false, message: 'Tailscale asks you to allow Serve for your tailnet first. Open the link, allow it, then try again.', enableUrl };
  if (/access denied|operator/i.test(out)) {
    return { ok: false, message: 'Tailscale refused the change for this user. On Windows, run the Tailscale app as usual and try again; on Linux run once: sudo tailscale set --operator=$USER' };
  }
  return { ok: false, message: `Tailscale could not publish SillyNexus: ${out.trim().split('\n').slice(-2).join(' ') || 'no answer'}` };
}

export async function unserveOnTailnet(run: Runner, port: ServePort): Promise<boolean> {
  const r = await run(['serve', `--https=${port}`, 'off'], 15_000);
  return r.code === 0;
}
