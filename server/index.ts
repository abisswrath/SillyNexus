import { existsSync, readFileSync } from 'node:fs';
import { writeEnvKey, writeEnvKeys } from './envfile.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { resolveConfig } from './auth.ts';
import type { ServerConfig } from './auth.ts';
import { validateEndpoint } from '../src/core/endpoint.ts';
import { createUpdater, RESTART_EXIT_CODE } from './update.ts';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import type { RequestListener } from 'node:http';
import { join } from 'node:path';
import { createRemoteControl, ensureLanCert, lanAddresses } from './remote.ts';
import { cliRunner, findTailscale } from './tailscale.ts';
import { parseAllowedHosts } from './auth.ts';
import { X509Certificate } from 'node:crypto';

const dev = process.argv.includes('--dev');

/** Reads a setting from the environment first, then from the git-ignored .env.local. */
function loadLocal(name: string): string | undefined {
  const fromEnv = process.env[name]?.trim();
  if (fromEnv) return fromEnv;
  if (!existsSync('.env.local')) return undefined;
  const re = new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`);
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = re.exec(line);
    if (m?.[1]) return m[1].replace(/^(['"])(.*)\1$/, '$2') || undefined;
  }
  return undefined;
}

async function main(): Promise<void> {
  if (!dev && !existsSync('dist/index.html')) {
    console.error('No build found. Run "npm run build" first, or use "npm run dev".');
    process.exit(1);
  }
  let cfg: ServerConfig;
  try {
    cfg = resolveConfig(loadLocal);
  } catch (e) {
    console.error(`Refusing to start: ${(e as Error).message}`);
    process.exit(1);
  }
  const { host, port } = cfg;
  const serverApiKey = loadLocal('NANOGPT_API_KEY');
  if (serverApiKey && !/^[\x21-\x7e]{1,4096}$/.test(serverApiKey)) {
    console.error('NANOGPT_API_KEY contains invalid characters.');
    process.exit(1);
  }
  const openRouterApiKey = loadLocal('OPENROUTER_API_KEY');
  if (openRouterApiKey && !/^[\x21-\x7e]{1,4096}$/.test(openRouterApiKey)) {
    console.error('OPENROUTER_API_KEY contains invalid characters.');
    process.exit(1);
  }
  const customApiKey = loadLocal('CUSTOM_API_KEY');
  if (customApiKey && !/^[!-~]{1,4096}$/.test(customApiKey)) {
    console.error('CUSTOM_API_KEY contains invalid characters.');
    process.exit(1);
  }
  const customUrl = loadLocal('CUSTOM_BASE_URL');
  const customEp = customUrl ? validateEndpoint(customUrl) : null;
  if (customEp && !customEp.ok) {
    console.error(`CUSTOM_BASE_URL is not usable: ${customEp.reason}`);
    process.exit(1);
  }
  const customBaseUrl = customEp?.ok ? customEp.url : undefined;
  const openRouterManagementKey = loadLocal('OPENROUTER_MANAGEMENT_KEY');
  if (openRouterManagementKey && !/^[\x21-\x7e]{1,4096}$/.test(openRouterManagementKey)) {
    console.error('OPENROUTER_MANAGEMENT_KEY contains invalid characters.');
    process.exit(1);
  }
  const opts: AppOptions = {
    serverApiKey,
    openRouterApiKey,
    customApiKey,
    customBaseUrl,
    persistCustomKey: (k, url) => writeEnvKeys('.env.local', [['CUSTOM_BASE_URL', url], ['CUSTOM_API_KEY', k]]),
    openRouterManagementKey,
    persistOpenRouterManagementKey: (k) => writeEnvKey('.env.local', 'OPENROUTER_MANAGEMENT_KEY', k),
    allowedHosts: cfg.allowedHosts,
    passphrase: cfg.passphrase,
    noAuth: cfg.noAuth,
    dataDir: cfg.dataDir,
    allowRemoteMcpStdio: /^(1|true|yes|on)$/i.test(loadLocal('SILLYNEXUS_ALLOW_REMOTE_MCP') ?? ''),
    persistServerKey: (k) => writeEnvKey('.env.local', 'NANOGPT_API_KEY', k),
    persistOpenRouterKey: (k) => writeEnvKey('.env.local', 'OPENROUTER_API_KEY', k),
  };
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version?: string }).version ?? '0.0.0';
  opts.version = version;
  // SILLYNEXUS_UPDATES=off turns the GitHub release check off entirely.
  if (!/^(off|0|false|no)$/i.test(loadLocal('SILLYNEXUS_UPDATES') ?? '')) {
    const repo = loadLocal('SILLYNEXUS_UPDATE_REPO');
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      console.error('SILLYNEXUS_UPDATE_REPO must look like owner/name.');
      process.exit(1);
    }
    opts.updater = createUpdater({ appDir: process.cwd(), currentVersion: version, repo: repo || undefined, launcher: process.env.SILLYNEXUS_LAUNCHER === '1' });
  }
  console.log(`SillyNexus ${version}${opts.updater ? '' : ' (update check off)'}`);
  const launcher = process.env.SILLYNEXUS_LAUNCHER === '1';
  // Home network: a second, HTTPS listener with a self-signed certificate for this computer's LAN addresses.
  let lan: { key: string; cert: string; addresses: string[]; fingerprint: string } | null = null;
  if (cfg.lanPort !== null) {
    const addresses = lanAddresses();
    const tls = ensureLanCert(join(process.cwd(), '.tls'), [...addresses, '127.0.0.1', 'localhost']);
    lan = { ...tls, addresses, fingerprint: new X509Certificate(tls.cert).fingerprint256 };
    for (const a of addresses) if (!cfg.allowedHosts.includes(a)) cfg.allowedHosts.push(a);
    if (!addresses.length) console.log('Home network access is on, but this computer has no home-network address right now.');
  }
  const tailscaleBin = findTailscale();
  const ENV_NAMES = ['SILLYNEXUS_PASSPHRASE', 'SILLYNEXUS_NO_AUTH', 'SILLYNEXUS_LAN', 'SILLYNEXUS_LAN_PORT', 'SILLYNEXUS_TAILSCALE_HOST', 'SILLYNEXUS_HOST', 'SILLYNEXUS_ALLOWED_HOSTS'];
  opts.remote = createRemoteControl({
    appPort: port,
    bindHost: host,
    manualHosts: parseAllowedHosts(loadLocal('SILLYNEXUS_ALLOWED_HOSTS')),
    running: { lanPort: cfg.lanPort, tailscaleHost: cfg.tailscaleHost },
    passphraseSet: !!cfg.passphrase,
    noAuth: cfg.noAuth,
    launcher,
    lanCertAddresses: lan?.addresses ?? [],
    lanFingerprint: lan?.fingerprint ?? null,
    tailscale: tailscaleBin ? cliRunner(tailscaleBin) : null,
    persist: (name, value) => writeEnvKey('.env.local', name, value),
    persistMany: (entries) => writeEnvKeys('.env.local', entries),
    envOverrides: ENV_NAMES.filter((n) => !!process.env[n]?.trim()),
    restart: () => process.exit(RESTART_EXIT_CODE),
  });
  if (process.env.NANOGPT_API_KEY?.trim()) console.log('Note: NANOGPT_API_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (process.env.OPENROUTER_API_KEY?.trim()) console.log('Note: OPENROUTER_API_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (process.env.OPENROUTER_MANAGEMENT_KEY?.trim()) console.log('Note: OPENROUTER_MANAGEMENT_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (openRouterManagementKey) console.log('OpenRouter management key loaded from the local environment (used only for balance; never sent to the browser).');
  if (serverApiKey) console.log('NanoGPT key loaded from the local environment (never sent to the browser).');
  if (openRouterApiKey) console.log('OpenRouter key loaded from the local environment (never sent to the browser).');
  if (customApiKey && customBaseUrl) console.log(`Key for ${customBaseUrl} loaded from the local environment (never sent to the browser).`);
  console.log(`Library sync folder: ${cfg.dataDir}`);
  if (cfg.allowedHosts.length) console.log(`Extra allowed hosts: ${cfg.allowedHosts.join(', ')}`);
  console.log(cfg.passphrase ? 'Passphrase login is required.' : cfg.noAuth ? 'No login (passwordless mode enabled for private network).' : 'No login (local-only mode).');
  const app = createApp(opts);
  let vite: { close(): Promise<void> } | null = null;
  if (dev) {
    const { createServer } = await import('vite');
    const v = await createServer({ server: { middlewareMode: true, hmr: { server: app } }, appType: 'spa' });
    vite = v;
    opts.devHandler = (req, res, next) => v.middlewares(req, res, next);
  }
  app.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Set PORT to another value.` : String(e));
    process.exit(1);
  });
  app.listen(port, host, () => {
    console.log(`SillyNexus ${dev ? '(dev) ' : ''}listening on http://${host}:${port}`);
  });
  let secure: HttpsServer | null = null;
  if (lan && cfg.lanPort !== null) {
    const lanPort = cfg.lanPort;
    const handler = app.listeners('request')[0] as RequestListener;
    secure = createHttpsServer({ key: lan.key, cert: lan.cert }, handler);
    secure.on('error', (e: NodeJS.ErrnoException) => {
      console.error(e.code === 'EADDRINUSE' ? `Home network port ${lanPort} is already in use. Choose another one in Settings → Other devices.` : String(e));
    });
    secure.listen(lanPort, '0.0.0.0', () => {
      for (const a of lan!.addresses) console.log(`Home network: https://${a}:${lanPort}`);
    });
  }
  const stop = (): void => {
    secure?.close();
    void (vite?.close() ?? Promise.resolve()).finally(() => app.close(() => process.exit(0)));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main();
