import { existsSync, readFileSync } from 'node:fs';
import { readEnvValue, resolveEnvFile, writeEnvKey, writeEnvKeys } from './envfile.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { resolveConfig } from './auth.ts';
import type { ServerConfig } from './auth.ts';
import { OPENCODE_GO_BASE_URL, openCodeRoot, validateEndpoint } from '../src/core/endpoint.ts';
import { clientName } from './openCode.ts';
import { OpenCodeAccount } from './openCodeAccount.ts';
import { createUpdater, installPending, RESTART_EXIT_CODE } from './update.ts';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import type { RequestListener } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createRemoteControl, ensureLanCert, lanAddresses } from './remote.ts';
import { cliRunner, findTailscale } from './tailscale.ts';
import { parseAllowedHosts } from './auth.ts';
import { X509Certificate } from 'node:crypto';

const dev = process.argv.includes('--dev');
const envFile = resolveEnvFile();

/** Reads a setting from the environment first, then from the local env file (`.env.local` by default). */
function loadLocal(name: string): string | undefined {
  return readEnvValue(envFile, name);
}

async function main(): Promise<void> {
  const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version?: string }).version ?? '0.0.0';
  if (!dev && installPending(process.cwd(), version)) process.exit(RESTART_EXIT_CODE);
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
  const openCodeApiKey = loadLocal('OPENCODE_API_KEY');
  if (openCodeApiKey && !/^[\x21-\x7e]{1,4096}$/.test(openCodeApiKey)) {
    console.error('OPENCODE_API_KEY contains invalid characters.');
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
    openCodeApiKey,
    customApiKey,
    customBaseUrl,
    persistCustomKey: (k, url) => writeEnvKeys(envFile, [['CUSTOM_BASE_URL', url], ['CUSTOM_API_KEY', k]]),
    localModels: (loadLocal('SILLYNEXUS_LOCAL_MODELS') ?? '').split(/[\s,]+/).flatMap((u) => {
      const ep = validateEndpoint(u);
      return ep.ok ? [ep.url] : [];
    }),
    persistLocalModels: (urls) => writeEnvKey(envFile, 'SILLYNEXUS_LOCAL_MODELS', urls.join(' ')),
    openRouterManagementKey,
    persistOpenRouterManagementKey: (k) => writeEnvKey(envFile, 'OPENROUTER_MANAGEMENT_KEY', k),
    allowedHosts: cfg.allowedHosts,
    passphrase: cfg.passphrase,
    noAuth: cfg.noAuth,
    dataDir: cfg.dataDir,
    requireCurrentClient: true,
    allowRemoteMcpStdio: /^(1|true|yes|on)$/i.test(loadLocal('SILLYNEXUS_ALLOW_REMOTE_MCP') ?? ''),
    persistServerKey: (k) => writeEnvKey(envFile, 'NANOGPT_API_KEY', k),
    persistOpenRouterKey: (k) => writeEnvKey(envFile, 'OPENROUTER_API_KEY', k),
    persistOpenCodeKey: (k) => writeEnvKey(envFile, 'OPENCODE_API_KEY', k),
  };
  opts.version = version;
  // Beside .env.local, under a name that Git, Docker and Vite's dev server already keep private.
  const openCodeAccount = new OpenCodeAccount({ file: join(dirname(resolve(envFile)), '.env.opencode.json'), name: clientName(version), usage: `${openCodeRoot(OPENCODE_GO_BASE_URL)}/usage` });
  opts.openCodeAccount = openCodeAccount;
  const docker = process.env.SILLYNEXUS_DOCKER === '1';
  const launcher = !docker && process.env.SILLYNEXUS_LAUNCHER === '1';
  // SILLYNEXUS_UPDATES=off turns the GitHub release check off entirely.
  if (!/^(off|0|false|no)$/i.test(loadLocal('SILLYNEXUS_UPDATES') ?? '')) {
    const repo = loadLocal('SILLYNEXUS_UPDATE_REPO');
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      console.error('SILLYNEXUS_UPDATE_REPO must look like owner/name.');
      process.exit(1);
    }
    opts.updater = createUpdater({ appDir: process.cwd(), currentVersion: version, repo: repo || undefined, launcher, docker });
  }
  console.log(`SillyNexus ${version}${opts.updater ? '' : ' (update check off)'}`);
  // Home network: a second, HTTPS listener with a self-signed certificate for this computer's LAN addresses.
  let lan: { key: string; cert: string; addresses: string[]; fingerprint: string } | null = null;
  if (cfg.lanPort !== null) {
    const addresses = lanAddresses();
    const tlsDir = loadLocal('SILLYNEXUS_TLS_DIR') || join(process.cwd(), '.tls');
    const tls = ensureLanCert(tlsDir, [...addresses, '127.0.0.1', 'localhost']);
    lan = { ...tls, addresses, fingerprint: new X509Certificate(tls.cert).fingerprint256 };
    for (const a of addresses) if (!cfg.allowedHosts.includes(a)) cfg.allowedHosts.push(a);
    if (!addresses.length) console.log('Home network access is on, but this computer has no home-network address right now.');
  }
  const tailscaleBin = findTailscale();
  const ENV_NAMES = ['SILLYNEXUS_PASSPHRASE', 'SILLYNEXUS_NO_AUTH', 'SILLYNEXUS_LAN', 'SILLYNEXUS_LAN_PORT', 'SILLYNEXUS_TAILSCALE_HOST', 'SILLYNEXUS_HOST', 'SILLYNEXUS_ALLOWED_HOSTS'];
  let lanBound = false;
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
    lanActive: () => lanBound,
    tailscale: tailscaleBin ? cliRunner(tailscaleBin) : null,
    persist: (name, value) => writeEnvKey(envFile, name, value),
    persistMany: (entries) => writeEnvKeys(envFile, entries),
    envOverrides: ENV_NAMES.filter((n) => !!process.env[n]?.trim()),
    restart: () => process.exit(RESTART_EXIT_CODE),
  });
  if (process.env.NANOGPT_API_KEY?.trim()) console.log('Note: NANOGPT_API_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (process.env.OPENROUTER_API_KEY?.trim()) console.log('Note: OPENROUTER_API_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (process.env.OPENCODE_API_KEY?.trim()) console.log('Note: OPENCODE_API_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (process.env.OPENROUTER_MANAGEMENT_KEY?.trim()) console.log('Note: OPENROUTER_MANAGEMENT_KEY is set in the environment; it overrides a key saved from the app after a restart.');
  if (openRouterManagementKey) console.log('OpenRouter management key loaded from the local environment (used only for balance; never sent to the browser).');
  if (serverApiKey) console.log('NanoGPT key loaded from the local environment (never sent to the browser).');
  if (openRouterApiKey) console.log('OpenRouter key loaded from the local environment (never sent to the browser).');
  if (openCodeApiKey) console.log('OpenCode key loaded from the local environment (never sent to the browser).');
  if (openCodeAccount.connected) console.log('Signed in to OpenCode (the sign-in is never sent to the browser).');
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
    const addr = app.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`SillyNexus ${dev ? '(dev) ' : ''}listening on http://${host}:${boundPort}`);
  });
  let secure: HttpsServer | null = null;
  if (lan && cfg.lanPort !== null) {
    const lanPort = cfg.lanPort;
    const handler = app.listeners('request')[0] as RequestListener;
    secure = createHttpsServer({ key: lan.key, cert: lan.cert }, handler);
    secure.on('error', (e: NodeJS.ErrnoException) => {
      lanBound = false;
      console.error(e.code === 'EADDRINUSE' ? `Home network port ${lanPort} is already in use. Choose another one in Settings → Other devices.` : String(e));
    });
    secure.listen(lanPort, '0.0.0.0', () => {
      lanBound = true;
      for (const a of lan!.addresses) console.log(`Home network: https://${a}:${lanPort}`);
    });
  }
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(0), 5000);
    deadline.unref();
    secure?.closeIdleConnections();
    secure?.close();
    app.closeIdleConnections();
    const closeMcp = (app as unknown as { closeMcp?: () => Promise<void> }).closeMcp;
    void Promise.allSettled([
      vite?.close() ?? Promise.resolve(),
      closeMcp ? closeMcp() : Promise.resolve(),
    ]).finally(() => app.close(() => { clearTimeout(deadline); process.exit(0); }));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main();
