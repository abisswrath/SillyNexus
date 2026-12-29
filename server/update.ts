// Self-update from the project's GitHub releases. Checking is a read-only GitHub API call; installing downloads the
// release source, overlays it on the app folder (never data/, .env.local, node_modules or .git) and asks the
// launcher to restart, which reinstalls dependencies and rebuilds. Git checkouts are never overwritten.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileProblem, renameWithRetry } from './fsStore.ts';

export const DEFAULT_UPDATE_REPO = 'abisswrath/SillyNexus';
/** Exit code that tells the launcher to install dependencies, rebuild and start again. */
export const RESTART_EXIT_CODE = 75;
/** Marker the launcher reads to run `npm install` before the next build. */
export const UPDATE_MARKER = '.update-pending';
/** Which version the launcher was last asked to install. It lives with the installed components, which no release contains. */
const INSTALLED = join('node_modules', '.sillynexus-version');
/** The download and the replaced files, until an update is finished. Beside the app, so moving a file is one quick step. */
const UPDATE_FOLDER = '.update-files';
const MAX_DOWNLOAD = 64 * 1024 * 1024;
const CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const PROTECTED = new Set(['data', '.env.local', '.env', '.env.opencode.json', 'node_modules', '.git', 'dist', '.tls']);
const ALLOWED_DOWNLOAD_HOSTS = new Set(['api.github.com', 'codeload.github.com', 'github.com']);

export interface UpdateOptions {
  appDir: string;
  currentVersion: string;
  /** owner/name on GitHub. */
  repo?: string;
  /** Started by the launcher, which restarts the app on RESTART_EXIT_CODE. */
  launcher: boolean;
  /** Running inside a Docker container, where updates happen by pulling a new image instead of overlaying files. */
  docker?: boolean;
  /** Test seams. */
  apiOrigin?: string;
  fetchImpl?: typeof fetch;
  extract?: (archive: string, into: string) => Promise<void>;
  onInstalled?: () => void;
}

export interface UpdateStatus {
  ok: true;
  current: string;
  latest: string | null;
  newer: boolean;
  notes: string;
  url: string | null;
  publishedAt: string | null;
  canInstall: boolean;
  /** Why installing from the app is unavailable, when it is. */
  installNote: string | null;
  checkedAt: string;
}
export type UpdateFailure = { ok: false; code: 'update_unavailable' | 'update_failed'; message: string };

/** Compares dotted numeric versions ("v0.10.1" > "0.9.9"); pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.trim().replace(/^v/i, '').split(/[-+]/)[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Whether the launcher still has to install and build this version: after an update, when the launcher that was replaced started the app
 * without doing so, or when somebody unzipped a new version over the folder. Asks once for each version, so it can never go round in circles.
 */
export function installPending(appDir: string, version: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SILLYNEXUS_LAUNCHER !== '1') return false;
  const marker = join(appDir, UPDATE_MARKER), installed = join(appDir, INSTALLED);
  try {
    if (existsSync(installed) && readFileSync(installed, 'utf8').trim() === version) return false;
    // The launcher sets SN_BUILD when it has just built the app from the files that are here now.
    const pending = existsSync(marker) || !env.SN_BUILD;
    if (pending) writeFileSync(marker, `${version}\n`);
    writeFileSync(installed, `${version}\n`);
    return pending;
  } catch {
    return false;
  }
}

function tarExtract(archive: string, into: string, timeoutMs = 120_000): Promise<void> {
  // bsdtar (Windows 10+, macOS) and GNU tar both read .tar.gz; GitHub tarballs have one top-level folder.
  return new Promise((resolve, reject) => {
    // Relative paths: GNU tar (Git for Windows) reads 'C:\...' as a remote host, bsdtar does not mind either way.
    const cwd = dirname(archive);
    const p = spawn('tar', ['-xzf', basename(archive), '-C', relative(cwd, into) || '.', '--strip-components=1'], { cwd, stdio: 'ignore', windowsHide: true });
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* ignore */ }
      finish(new Error('Unpacking the download took too long. Try again.'));
    }, timeoutMs);
    const failed = (why: string) => finish(new Error(`The download could not be unpacked (${why}). Try again.`));
    p.on('error', (e) => failed(e.message));
    p.on('exit', (code) => (code === 0 ? finish() : failed(`tar ended with code ${code}`)));
  });
}

export function createUpdater(opts: UpdateOptions) {
  const repo = opts.repo ?? DEFAULT_UPDATE_REPO;
  const api = opts.apiOrigin ?? 'https://api.github.com';
  const doFetch = opts.fetchImpl ?? fetch;
  const gitCheckout = existsSync(join(opts.appDir, '.git'));
  let cache: { at: number; status: UpdateStatus; tarball: string | null } | null = null;
  let installing = false;

  const installNote = (newer: boolean, tarball: string | null): string | null => {
    if (!newer) return null;
    if (opts.docker) return 'This instance runs in Docker. Update by pulling the latest image and recreating the container (for example: docker compose pull && docker compose up -d).';
    if (gitCheckout) return 'This copy is a Git checkout. Update it with git pull.';
    if (!opts.launcher) return 'Install from the app works when SillyNexus is started with Start SillyNexus.bat. Otherwise download the release and replace the app files.';
    if (!tarball) return 'This release has no downloadable source.';
    return null;
  };

  async function check(force = false): Promise<UpdateStatus | UpdateFailure> {
    if (cache && !force && Date.now() - cache.at < CHECK_TTL_MS) return cache.status;
    if (cache && force && Date.now() - cache.at < 30_000) return cache.status;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    try {
      const r = await doFetch(`${api}/repos/${repo}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'SillyNexus-updater' },
        redirect: 'follow',
        signal: ac.signal,
      });
      if (r.status === 404) { await r.body?.cancel().catch(() => undefined); return { ok: false, code: 'update_unavailable', message: 'No release has been published yet.' }; }
      if (!r.ok) { await r.body?.cancel().catch(() => undefined); return { ok: false, code: 'update_unavailable', message: `GitHub answered HTTP ${r.status}. Try again later.` }; }
      const rawText = await r.text();
      if (Buffer.byteLength(rawText, 'utf8') > 512 * 1024) return { ok: false, code: 'update_unavailable', message: 'GitHub release response was unexpectedly large.' };
      const j = JSON.parse(rawText) as Record<string, unknown>;
      const latest = typeof j.tag_name === 'string' ? j.tag_name.replace(/^v/i, '') : null;
      const newer = !!latest && compareVersions(latest, opts.currentVersion) > 0;
      const tarball = typeof j.tarball_url === 'string' ? j.tarball_url : null;
      const status: UpdateStatus = {
        ok: true,
        current: opts.currentVersion,
        latest,
        newer,
        notes: typeof j.body === 'string' ? j.body.slice(0, 20_000) : '',
        url: typeof j.html_url === 'string' ? j.html_url : null,
        publishedAt: typeof j.published_at === 'string' ? j.published_at : null,
        canInstall: newer && installNote(newer, tarball) === null,
        installNote: installNote(newer, tarball),
        checkedAt: new Date().toISOString(),
      };
      cache = { at: Date.now(), status, tarball };
      return status;
    } catch {
      return { ok: false, code: 'update_unavailable', message: 'Could not reach GitHub to check for updates.' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Downloads with redirects followed by hand, only to GitHub hosts, with a timeout and size cap. */
  async function download(url: string, file: string): Promise<void> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 180_000);
    let next = url;
    try {
      for (let hop = 0; hop < 5; hop++) {
        const u = new URL(next);
        if (u.protocol !== 'https:' && !opts.apiOrigin) throw new Error('Refusing a non-HTTPS download.');
        if (!ALLOWED_DOWNLOAD_HOSTS.has(u.hostname) && !opts.apiOrigin) throw new Error(`Refusing to download from ${u.hostname}.`);
        const r = await doFetch(next, { headers: { 'user-agent': 'SillyNexus-updater' }, redirect: 'manual', signal: ac.signal });
        if (r.status >= 300 && r.status < 400) {
          const loc = r.headers.get('location');
          await r.body?.cancel().catch(() => undefined);
          if (!loc) throw new Error('A redirect had no location.');
          next = new URL(loc, next).href;
          continue;
        }
        if (!r.ok || !r.body) {
          await r.body?.cancel().catch(() => undefined);
          throw new Error(`The download failed with HTTP ${r.status}.`);
        }
        const chunks: Uint8Array[] = [];
        let size = 0;
        const reader = r.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_DOWNLOAD) {
            await reader.cancel().catch(() => undefined);
            throw new Error('The download is larger than expected.');
          }
          chunks.push(value);
        }
        await writeFile(file, Buffer.concat(chunks));
        return;
      }
      throw new Error('Too many redirects.');
    } catch (e) {
      // What fetch says ("fetch failed", "This operation was aborted") helps nobody.
      if (ac.signal.aborted || e instanceof TypeError) throw new Error('The download from GitHub was cut off. Check your internet connection and try again.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Puts the new files in place, keeping the old ones in `keep`. When one cannot be replaced, all of them go back. Answers with the error, and whether that worked. */
  async function replaceFiles(from: string, keep: string): Promise<{ error: unknown; restored: boolean } | null> {
    const files = (await readdir(from, { recursive: true, withFileTypes: true }))
      .filter((e) => e.isFile()).map((e) => relative(from, join(e.parentPath, e.name))).filter((f) => !PROTECTED.has(f.split(sep)[0]!));
    // Last, so an update that was cut off still counts as the old version, and is offered again.
    files.sort((a, b) => Number(a === 'package.json') - Number(b === 'package.json'));
    const move = (a: string, b: string) => renameWithRetry(a, b).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
    const done: string[] = [];
    try {
      for (const f of files) {
        await mkdir(dirname(join(keep, f)), { recursive: true });
        await mkdir(dirname(join(opts.appDir, f)), { recursive: true });
        await move(join(opts.appDir, f), join(keep, f));
        done.push(f);
        await renameWithRetry(join(from, f), join(opts.appDir, f));
      }
      return null;
    } catch (error) {
      let restored = true;
      for (const f of done.reverse()) {
        await rm(join(opts.appDir, f), { force: true }).then(() => move(join(keep, f), join(opts.appDir, f))).catch(() => { restored = false; });
      }
      return { error, restored };
    }
  }

  async function install(): Promise<{ ok: true; version: string; restarting: boolean } | UpdateFailure> {
    if (installing) return { ok: false, code: 'update_failed', message: 'An update is already being installed.' };
    installing = true;
    const work = join(opts.appDir, UPDATE_FOLDER), marker = join(opts.appDir, UPDATE_MARKER);
    let installed = false, keepOld = false;
    try {
      const status = await check(true);
      if (!status.ok) return status;
      if (!status.newer) return { ok: false, code: 'update_unavailable', message: 'SillyNexus is already up to date.' };
      if (!status.canInstall || !cache?.tarball) return { ok: false, code: 'update_unavailable', message: status.installNote ?? 'This update cannot be installed from the app.' };
      const archive = join(work, 'release.tar.gz'), staging = join(work, 'new');
      await rm(work, { recursive: true, force: true });
      await mkdir(staging, { recursive: true });
      await download(cache.tarball, archive);
      await (opts.extract ?? tarExtract)(archive, staging);
      const pkg = JSON.parse(await readFile(join(staging, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
      if (pkg.name !== 'sillynexus' || typeof pkg.version !== 'string' || compareVersions(pkg.version, status.latest ?? '') !== 0) {
        throw new Error('The downloaded files are not the expected SillyNexus release.');
      }
      // Before the first file, so the launcher also repairs an update that was cut off halfway.
      await writeFile(marker, `${status.latest}\n`);
      const failed = await replaceFiles(staging, join(work, 'old'));
      if (failed && !failed.restored) {
        keepOld = true;
        console.error(`Update stopped halfway: ${String(failed.error)}. The files that were replaced are in ${join(work, 'old')}.`);
        return { ok: false, code: 'update_failed', message: 'The update stopped halfway and some files could not be put back. Close SillyNexus, download the latest release from GitHub and unzip it over the SillyNexus folder. Your stories are safe.' };
      }
      if (failed) {
        await rm(marker, { force: true });
        throw failed.error;
      }
      installed = true;
      return { ok: true, version: status.latest ?? '', restarting: true };
    } catch (e) {
      console.error(`Update failed: ${String(e)}`);
      return { ok: false, code: 'update_failed', message: `The update was not installed, and nothing was changed. ${fileProblem(e)?.message ?? (e as Error).message}` };
    } finally {
      if (!keepOld) await rm(work, { recursive: true, force: true }).catch(() => undefined);
      installing = installed;
      // Let the response reach the browser before the process exits.
      if (installed) setTimeout(() => (opts.onInstalled ?? (() => process.exit(RESTART_EXIT_CODE)))(), 400);
    }
  }
  return { check, install, gitCheckout };
}
