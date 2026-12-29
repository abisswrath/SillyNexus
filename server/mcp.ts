import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { sniffImage } from '../src/core/media.ts';
import { atomicWriteFile, redactSecrets } from './fsStore.ts';
import { isPrivateOrSpecialHost, normalizeHost, resolvePublicAddresses, sanitizeMcpHeaders } from './netGuard.ts';

const APP_VERSION: string = (() => {
  try { return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version || '0.0.0'; }
  catch { return '0.0.0'; }
})();

/** Max base64 payload accepted for one MCP image/resource (~12 MB decoded). */
const MAX_MCP_IMAGE_B64 = 16 * 1024 * 1024;

export type McpTransportKind = 'stdio' | 'http';

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransportKind;
  enabled: boolean;
  /** stdio transport */
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** True when the server script was generated locally under <dataDir>/mcp-scripts/ */
  scaffoldedScript?: string;
  /** Streamable HTTP transport */
  url?: string;
  bearerToken?: string;
  headers?: Record<string, string>;
}

/** Public view sent to the browser: secrets/tokens/env values are never echoed back. */
export interface PublicMcpServer {
  id: string;
  name: string;
  transport: McpTransportKind;
  enabled: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  envKeys?: string[];
  url?: string;
  hasBearerToken?: boolean;
  headerKeys?: string[];
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
  logs: string[];
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  description: string;
  mimeType?: string;
}

export interface McpPromptInfo {
  name: string;
  description: string;
}

interface ActiveSession {
  client: Client;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
}

interface ServerStatus {
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
}

export interface McpKit {
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string): void;
  readAllowed(req: IncomingMessage): boolean;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
  isLocalAllowed(req: IncomingMessage): boolean;
  /** True only for loopback requests (or explicit SILLYNEXUS_ALLOW_REMOTE_MCP=1). Guards adding, editing and scaffolding stdio servers. */
  isStdioAllowed(req: IncomingMessage): boolean;
  /** Whether this request may start or call a stdio server that is already set up, because it runs a program on this computer. */
  isStdioUseAllowed(req: IncomingMessage): boolean;
}

const STDIO_REFUSED = 'This MCP server runs a program on the computer that runs SillyNexus. To use it from other devices, set an access passphrase on that computer in Settings → Play on your phone or other devices.';

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const NAME_RE = /^[\w .:-]{1,80}$/;

function slugId(name: string, used: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'mcp';
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base.slice(0, 42)}-${i}`;
  return id;
}

export function validateMcpServer(server: Partial<McpServerConfig>): string | null {
  if (!server.name || !NAME_RE.test(server.name.trim())) {
    return 'Server name must be 1–80 letters, digits, spaces, ".", "-", "_" or ":".';
  }
  if (server.transport !== 'stdio' && server.transport !== 'http') {
    return 'Transport must be "stdio" or "http".';
  }
  if (server.transport === 'stdio') {
    if (typeof server.command !== 'string' || !server.command.trim() || server.command.length > 300) {
      return 'Stdio MCP servers require a command/executable.';
    }
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((a) => typeof a !== 'string'))) {
      return 'Arguments must be an array of strings.';
    }
    if (server.env !== undefined && (!server.env || typeof server.env !== 'object' || Array.isArray(server.env))) {
      return 'Environment variables must be a key/value object.';
    }
  } else {
    if (typeof server.url !== 'string' || !server.url.trim()) return 'HTTP MCP servers require a URL.';
    let u: URL;
    try { u = new URL(server.url.trim()); } catch { return 'Invalid MCP server URL.'; }
    const host = normalizeHost(u.hostname);
    const localhost = ['localhost', '127.0.0.1', '::1'].includes(host);
    if (u.username || u.password) return 'Remove credentials from the URL; use Bearer token instead.';
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && localhost))) {
      return 'Remote MCP requires HTTPS; plain HTTP is allowed only on localhost.';
    }
    if (!localhost && isPrivateOrSpecialHost(host)) {
      return 'Remote HTTP MCP cannot target private, link-local, or special-use network addresses.';
    }
  }
  return null;
}

export interface ScaffoldToolSpec {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  /** Async JS function body receiving (args, ctx) where ctx = { fetch, crypto, URL, env }. */
  handlerCode: string;
}

export interface ScaffoldMcpInput {
  name: string;
  description?: string;
  tools: ScaffoldToolSpec[];
  env?: Record<string, string>;
  /** Explicit confirmation required to replace an existing MCP server with the same name. */
  overwrite?: boolean;
}

const TOOL_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

/** Generates a zero-dependency Node.js ESM stdio MCP server implementing JSON-RPC 2.0 (2024-11-05 / 2025-03-26). */
export function buildScaffoldScriptSource(input: ScaffoldMcpInput): string {
  const safeName = input.name.trim().slice(0, 80);
  const toolMeta = input.tools.map((t) => ({
    name: t.name.trim(),
    description: String(t.description || t.name).slice(0, 600),
    inputSchema: (t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema))
      ? t.inputSchema
      : { type: 'object', properties: {} },
  }));
  const handlerEntries = input.tools.map((t) => {
    const body = String(t.handlerCode || 'return { ok: true };').slice(0, 16_000);
    return `  ${JSON.stringify(t.name.trim())}: async (args, ctx) => {\n${body}\n  }`;
  }).join(',\n');

  return `// Auto-generated local SillyNexus MCP server: ${safeName}
import crypto from 'node:crypto';
import readline from 'node:readline';

const SERVER_INFO = { name: ${JSON.stringify(safeName)}, version: '1.0.0' };
const TOOLS = ${JSON.stringify(toolMeta, null, 2)};
const HANDLERS = {
${handlerEntries}
};

const CTX = {
  fetch: globalThis.fetch.bind(globalThis),
  crypto,
  URL,
  URLSearchParams,
  Buffer,
  env: process.env,
};

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

function formatResult(out) {
  if (out && typeof out === 'object' && Array.isArray(out.content)) return out;
  if (out && typeof out === 'object' && out.type === 'image' && typeof out.data === 'string') {
    return { content: [{ type: 'image', data: out.data, mimeType: out.mimeType || 'image/png' }] };
  }
  const text = typeof out === 'string' ? out : JSON.stringify(out ?? { ok: true }, null, 2);
  return { content: [{ type: 'text', text }] };
}

async function handle(req) {
  const { id, method, params } = req || {};
  if (method === 'notifications/initialized' || id === undefined) return;
  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'resources/list') return send({ jsonrpc: '2.0', id, result: { resources: [] } });
    if (method === 'prompts/list') return send({ jsonrpc: '2.0', id, result: { prompts: [] } });
    if (method === 'tools/call') {
      const name = params?.name;
      const fn = HANDLERS[name];
      if (!fn) return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown tool: ' + String(name) } });
      const out = await fn(params?.arguments || {}, CTX);
      return send({ jsonrpc: '2.0', id, result: formatResult(out) });
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported method: ' + String(method) } });
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try { void handle(JSON.parse(trimmed)); }
  catch (e) { process.stderr.write('Invalid JSON-RPC input: ' + String(e) + '\\n'); }
});
process.stdin.on('end', () => process.exit(0));
`;
}

export class McpManager {
  private readonly dataDir: string | null;
  private readonly filePath: string | null;
  private servers: McpServerConfig[] = [];
  private loaded = false;
  private sessions = new Map<string, ActiveSession>();
  private pending = new Map<string, Promise<ActiveSession>>();
  private statuses = new Map<string, ServerStatus>();
  private logs = new Map<string, string[]>();
  private loadPromise: Promise<void> | null = null;
  private persistChain: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? null;
    this.filePath = dataDir ? join(dataDir, 'mcp-servers.json') : null;
  }

  private ensureLoaded(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      if (this.filePath && existsSync(this.filePath)) {
        try {
          const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as unknown;
          if (Array.isArray(raw)) {
            this.servers = raw.filter((s): s is McpServerConfig =>
              !!s && typeof s === 'object' && typeof (s as McpServerConfig).id === 'string' && validateMcpServer(s as McpServerConfig) === null);
          }
        } catch {
          this.servers = [];
        }
      }
      this.loaded = true;
    })().finally(() => { this.loadPromise = null; });
    return this.loadPromise;
  }

  private persist(): Promise<void> {
    const file = this.filePath;
    if (!file) return Promise.resolve();
    const run = async () => {
      await atomicWriteFile(file, JSON.stringify(this.servers, null, 2));
    };
    const next = this.persistChain.then(run, run);
    this.persistChain = next.catch(() => undefined);
    return next;
  }

  private redactFor(id: string, raw: string): string {
    const srv = this.servers.find((s) => s.id === id);
    if (!srv) return raw;
    const secrets: string[] = [];
    if (srv.bearerToken && srv.bearerToken.length >= 4) secrets.push(srv.bearerToken);
    if (srv.env) for (const v of Object.values(srv.env)) if (v && v.length >= 4) secrets.push(v);
    if (srv.headers) for (const v of Object.values(srv.headers)) if (v && v.length >= 4) secrets.push(v);
    return redactSecrets(raw, secrets);
  }

  private appendLog(id: string, chunk: unknown): void {
    const text = this.redactFor(id, String(chunk ?? '')).trimEnd();
    if (!text) return;
    const list = this.logs.get(id) ?? [];
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) list.push(`[${new Date().toLocaleTimeString()}] ${line.slice(0, 400)}`);
    }
    this.logs.set(id, list.slice(-60));
  }

  private toPublic(s: McpServerConfig): PublicMcpServer {
    const st = this.statuses.get(s.id) ?? { status: 'disconnected' as const, tools: [], resources: [], prompts: [] };
    return {
      id: s.id,
      name: s.name,
      transport: s.transport,
      enabled: s.enabled,
      ...(s.command ? { command: s.command } : {}),
      ...(s.args ? { args: s.args } : {}),
      ...(s.cwd ? { cwd: s.cwd } : {}),
      ...(s.env && Object.keys(s.env).length ? { envKeys: Object.keys(s.env) } : {}),
      ...(s.url ? { url: s.url } : {}),
      ...(s.bearerToken ? { hasBearerToken: true } : {}),
      ...(s.headers && Object.keys(s.headers).length ? { headerKeys: Object.keys(s.headers) } : {}),
      status: st.status,
      ...(st.error ? { error: st.error } : {}),
      tools: st.tools,
      resources: st.resources,
      prompts: st.prompts,
      logs: (this.logs.get(s.id) ?? []).slice(-25),
    };
  }

  async listServers(): Promise<PublicMcpServer[]> {
    await this.ensureLoaded();
    return this.servers.map((s) => this.toPublic(s));
  }

  /** Whether this server is a program on this computer. */
  async isStdio(id: string): Promise<boolean> {
    await this.ensureLoaded();
    return this.servers.some((s) => s.id === id && s.transport === 'stdio');
  }

  async saveServer(input: Partial<McpServerConfig>): Promise<PublicMcpServer> {
    await this.ensureLoaded();
    const err = validateMcpServer(input);
    if (err) throw new Error(err);
    const existing = input.id ? this.servers.find((s) => s.id === input.id) : undefined;
    // A token was given for one address. Kept with another one, it would be sent to whoever answers there.
    const sameUrl = input.transport === 'http' && !!existing?.url && new URL(existing.url).href === new URL(input.url!.trim()).href;
    const id = existing ? existing.id : (input.id && ID_RE.test(input.id) && !this.servers.some((s) => s.id === input.id)
      ? input.id
      : slugId(input.name!.trim(), new Set(this.servers.map((s) => s.id))));

    const next: McpServerConfig = {
      id,
      name: input.name!.trim(),
      transport: input.transport!,
      enabled: input.enabled !== false,
      ...(input.transport === 'stdio' ? {
        command: input.command!.trim(),
        args: Array.isArray(input.args) ? input.args.map(String) : [],
        ...(input.cwd?.trim() ? { cwd: input.cwd.trim() } : {}),
        ...(existing?.scaffoldedScript ? { scaffoldedScript: existing.scaffoldedScript } : {}),
        // Keep existing env secrets when editing without supplying new ones
        env: input.env !== undefined ? Object.fromEntries(Object.entries(input.env).map(([k, v]) => [k, String(v)])) : existing?.env,
      } : {
        url: input.url!.trim(),
        bearerToken: input.bearerToken !== undefined ? (input.bearerToken.trim() || undefined) : sameUrl ? existing?.bearerToken : undefined,
        headers: input.headers !== undefined ? Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k, String(v)])) : sameUrl ? existing?.headers : undefined,
      }),
    };

    if (existing) {
      await this.disconnect(id);
      this.servers = this.servers.map((s) => (s.id === id ? next : s));
    } else {
      if (this.servers.length >= 24) throw new Error('At most 24 MCP servers can be configured.');
      this.servers = [...this.servers, next];
    }
    await this.persist();
    return this.toPublic(next);
  }

  async removeServer(id: string): Promise<boolean> {
    await this.ensureLoaded();
    const idx = this.servers.findIndex((s) => s.id === id);
    if (idx < 0) return false;
    const removed = this.servers[idx]!;
    await this.disconnect(id);
    this.servers.splice(idx, 1);
    this.statuses.delete(id);
    this.logs.delete(id);
    await this.persist();
    if (removed.scaffoldedScript && this.dataDir) {
      const scriptsRoot = resolve(join(this.dataDir, 'mcp-scripts'));
      const candidate = resolve(removed.scaffoldedScript);
      if (candidate.startsWith(scriptsRoot + sep)) {
        await unlink(candidate).catch(() => undefined);
      }
    }
    return true;
  }

  /** Builds, saves, and hot-connects a self-contained local Node.js MCP server inside <dataDir>/mcp-scripts/. */
  async scaffoldServer(input: ScaffoldMcpInput): Promise<{ server: PublicMcpServer; servers: PublicMcpServer[]; scriptPath: string }> {
    await this.ensureLoaded();
    if (!this.dataDir) throw new Error('Server dataDir is required to scaffold local MCP scripts.');
    if (!input.name || !NAME_RE.test(input.name.trim())) {
      throw new Error('Server name must be 1–80 letters, digits, spaces, ".", "-", "_" or ":".');
    }
    if (!Array.isArray(input.tools) || input.tools.length === 0 || input.tools.length > 16) {
      throw new Error('Provide between 1 and 16 tools to scaffold an MCP server.');
    }
    const seenToolNames = new Set<string>();
    for (const t of input.tools) {
      if (!t || typeof t.name !== 'string' || !TOOL_NAME_RE.test(t.name.trim())) {
        throw new Error(`Invalid tool name "${String(t?.name ?? '')}". Use letters, digits, "_" or "-".`);
      }
      if (seenToolNames.has(t.name.trim())) throw new Error(`Duplicate tool name "${t.name.trim()}".`);
      seenToolNames.add(t.name.trim());
      if (typeof t.handlerCode !== 'string' || !t.handlerCode.trim() || t.handlerCode.length > 16_000) {
        throw new Error(`Tool "${t.name}" requires non-empty JS handlerCode (max 16 KB).`);
      }
      // Syntax-check each handler in memory BEFORE touching disk so malformed code never overwrites a working script.
      try {
        new vm.Script(`(async (args, ctx) => {\n${t.handlerCode}\n})`);
      } catch (syntaxErr) {
        throw new Error(`Syntax error in tool "${t.name}": ${syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr)}`);
      }
    }

    const existing = this.servers.find((s) => s.name.toLowerCase() === input.name.trim().toLowerCase());
    if (existing && input.overwrite !== true) {
      throw new Error(`An MCP server named "${existing.name}" already exists. Choose a distinct name or confirm overwriting it.`);
    }
    if (!existing && this.servers.length >= 24) {
      throw new Error('At most 24 MCP servers can be configured.');
    }
    const id = existing ? existing.id : slugId(input.name.trim(), new Set(this.servers.map((s) => s.id)));
    if (existing) await this.disconnect(id);
    const scriptsDir = resolve(join(this.dataDir, 'mcp-scripts'));
    const scriptPath = resolve(join(scriptsDir, `${id}.mjs`));
    if (!scriptPath.startsWith(scriptsDir + sep)) throw new Error('Invalid MCP script path.');

    const source = buildScaffoldScriptSource(input);
    await atomicWriteFile(scriptPath, source);

    // Never silently inherit existing.env secrets when replacing a server's executable code via scaffold.
    const saved = await this.saveServer({
      id,
      name: input.name.trim(),
      transport: 'stdio',
      enabled: true,
      command: process.execPath,
      args: [scriptPath],
      env: input.env ?? {},
    });
    const rec = this.servers.find((s) => s.id === saved.id);
    if (rec) {
      rec.scaffoldedScript = scriptPath;
      await this.persist();
    }
    const connected = await this.connect(saved.id);
    return { server: connected, servers: await this.listServers(), scriptPath };
  }

  async connect(id: string): Promise<PublicMcpServer> {
    await this.ensureLoaded();
    if (this.closed) throw new Error('MCP manager is shut down.');
    const srv = this.servers.find((s) => s.id === id);
    if (!srv) throw new Error(`MCP server "${id}" not found.`);
    if (!srv.enabled) throw new Error(`MCP server "${srv.name}" is disabled.`);
    if (this.sessions.has(id)) return this.toPublic(srv);
    if (this.pending.has(id)) {
      await this.pending.get(id);
      return this.toPublic(srv);
    }
    const op = this.openSession(srv);
    this.pending.set(id, op);
    try {
      await op;
      return this.toPublic(srv);
    } finally {
      this.pending.delete(id);
    }
  }

  private async openSession(srv: McpServerConfig): Promise<ActiveSession> {
    this.statuses.set(srv.id, { status: 'connecting', tools: [], resources: [], prompts: [] });
    const client = new Client({ name: 'sillynexus', version: APP_VERSION }, { capabilities: {} });
    try {
      let transport: StdioClientTransport | StreamableHTTPClientTransport;
      if (srv.transport === 'stdio') {
        const env: Record<string, string> = { ...getDefaultEnvironment() };
        if (srv.env) for (const [k, v] of Object.entries(srv.env)) env[k] = String(v);
        transport = new StdioClientTransport({
          command: srv.command!,
          args: srv.args ?? [],
          ...(srv.cwd ? { cwd: srv.cwd } : {}),
          env,
          stderr: 'pipe',
        });
        transport.stderr?.on('data', (chunk: unknown) => this.appendLog(srv.id, chunk));
      } else {
        const target = new URL(srv.url!);
        const host = normalizeHost(target.hostname);
        const localhost = ['localhost', '127.0.0.1', '::1'].includes(host);
        if (!localhost) {
          // Fail closed on DNS failure or private resolution.
          await resolvePublicAddresses(host);
        }
        const headers = sanitizeMcpHeaders(srv.headers, !!srv.bearerToken);
        if (srv.bearerToken) headers.Authorization = `Bearer ${srv.bearerToken}`;
        transport = new StreamableHTTPClientTransport(target, {
          requestInit: { redirect: 'error', headers },
        });
      }

      await client.connect(transport, { timeout: 25_000 });
      if (this.closed) {
        await client.close().catch(() => undefined);
        throw new Error('MCP manager closed.');
      }

      // Paginated tool discovery (bounded both by tool cap AND independent page cap; skipped when server advertises no tools capability).
      const MAX_DISCOVERED_TOOLS = 100;
      const MAX_DISCOVERY_PAGES = 10;
      const tools: McpToolInfo[] = [];
      const caps = client.getServerCapabilities();
      if (!caps || caps.tools !== undefined) {
        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        let pages = 0;
        try {
          do {
            pages++;
            const res = await client.listTools(cursor ? { cursor } : {}, { timeout: 20_000 });
            const remaining = MAX_DISCOVERED_TOOLS - tools.length;
            for (const t of (res.tools ?? []).slice(0, Math.max(0, remaining))) {
              tools.push({
                name: t.name,
                description: String(t.description ?? '').slice(0, 600),
                inputSchema: (t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }) as Record<string, unknown>,
              });
            }
            cursor = res.nextCursor;
            if (cursor && seenCursors.has(cursor)) break;
            if (cursor) seenCursors.add(cursor);
          } while (cursor && tools.length < MAX_DISCOVERED_TOOLS && pages < MAX_DISCOVERY_PAGES);
        } catch (err) {
          // Resources-only or prompts-only MCP servers may reject tools/list with Method not found.
          const msg = err instanceof Error ? err.message : '';
          if (!/method not found|-32601|not supported/i.test(msg)) throw err;
        }
      }

      let resources: McpResourceInfo[] = [];
      let prompts: McpPromptInfo[] = [];
      try {
        const r = await client.listResources({}, { timeout: 6000 });
        resources = (r.resources ?? []).slice(0, 60).map((item) => ({
          uri: item.uri,
          name: item.name,
          description: String(item.description ?? '').slice(0, 300),
          ...(item.mimeType ? { mimeType: item.mimeType } : {}),
        }));
      } catch { /* server may not support resources */ }
      try {
        const p = await client.listPrompts({}, { timeout: 6000 });
        prompts = (p.prompts ?? []).slice(0, 40).map((item) => ({
          name: item.name,
          description: String(item.description ?? '').slice(0, 300),
        }));
      } catch { /* server may not support prompts */ }

      const session: ActiveSession = { client, tools, resources, prompts };
      this.sessions.set(srv.id, session);
      client.onclose = () => {
        if (this.sessions.get(srv.id) === session) {
          this.sessions.delete(srv.id);
          this.statuses.set(srv.id, { status: 'disconnected', tools: [], resources: [], prompts: [] });
        }
      };
      this.statuses.set(srv.id, { status: 'connected', tools, resources, prompts });
      return session;
    } catch (e) {
      await client.close().catch(() => undefined);
      const msg = this.redactFor(srv.id, e instanceof Error ? e.message : 'Connection failed.').slice(0, 240);
      this.appendLog(srv.id, `Connection error: ${msg}`);
      this.statuses.set(srv.id, { status: 'error', error: msg, tools: [], resources: [], prompts: [] });
      throw new Error(`MCP connection failed (${srv.name}): ${msg}`);
    }
  }

  async disconnect(id: string): Promise<void> {
    if (this.pending.has(id)) await this.pending.get(id)?.catch(() => undefined);
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    if (session) await session.client.close().catch(() => undefined);
    this.statuses.set(id, { status: 'disconnected', tools: [], resources: [], prompts: [] });
  }

  async callTool(
    serverId: string,
    tool: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<{ text: string; images: Array<{ type: string; base64: string }>; isError: boolean }> {
    signal?.throwIfAborted();
    await this.connect(serverId);
    const session = this.sessions.get(serverId);
    if (!session) throw new Error(`MCP server "${serverId}" is not connected.`);
    if (!session.tools.some((t) => t.name === tool)) {
      throw new Error(`Tool "${tool}" is not advertised by MCP server "${serverId}".`);
    }
    const result = await session.client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: 90_000 });
    const parts = Array.isArray(result.content) ? result.content : [];
    const textChunks: string[] = [];
    const images: Array<{ type: string; base64: string }> = [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      if (p.type === 'text' && typeof p.text === 'string') {
        textChunks.push(p.text);
      } else if (p.type === 'image' && images.length < 6 && typeof p.data === 'string' && p.data.length <= MAX_MCP_IMAGE_B64) {
        const buf = Buffer.from(p.data, 'base64');
        const sniff = sniffImage(new Uint8Array(buf));
        if (sniff.ok) images.push({ type: sniff.type, base64: buf.toString('base64') });
      } else if (p.type === 'resource' && p.resource && typeof p.resource === 'object') {
        const r = p.resource as Record<string, unknown>;
        if (typeof r.text === 'string') textChunks.push(r.text);
      }
    }
    const structured = result.structuredContent ? JSON.stringify(result.structuredContent) : '';
    const combined = [textChunks.join('\n'), structured].filter(Boolean).join('\n').slice(0, 24_000);
    return { text: combined || '(empty tool result)', images, isError: result.isError === true };
  }

  async readResource(serverId: string, uri: string, signal?: AbortSignal): Promise<{ text?: string; image?: { type: string; base64: string } }> {
    signal?.throwIfAborted();
    await this.connect(serverId);
    const session = this.sessions.get(serverId);
    if (!session) throw new Error(`MCP server "${serverId}" is not connected.`);
    const res = await session.client.readResource({ uri }, { signal, timeout: 30_000 });
    const contents = Array.isArray(res.contents) ? res.contents : [];
    const textParts: string[] = [];
    let image: { type: string; base64: string } | undefined;
    for (const c of contents) {
      if (!c || typeof c !== 'object') continue;
      const item = c as Record<string, unknown>;
      if (typeof item.text === 'string') textParts.push(item.text);
      else if (typeof item.blob === 'string' && item.blob.length <= MAX_MCP_IMAGE_B64 && !image) {
        const buf = Buffer.from(item.blob, 'base64');
        const sniff = sniffImage(new Uint8Array(buf));
        if (sniff.ok) image = { type: sniff.type, base64: buf.toString('base64') };
      }
    }
    return {
      ...(textParts.length ? { text: textParts.join('\n').slice(0, 24_000) } : {}),
      ...(image ? { image } : {}),
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    const ids = [...new Set([...this.sessions.keys(), ...this.pending.keys()])];
    await Promise.allSettled(ids.map((id) => this.disconnect(id)));
  }
}

export async function mcpRoute(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  manager: McpManager,
  kit: McpKit,
): Promise<void> {
  if (!kit.isLocalAllowed(req)) {
    return kit.fail(res, 403, 'forbidden', 'Set a server passphrase to manage or use MCP servers from another device.');
  }

  if (path === '/api/mcp/servers' && req.method === 'GET') {
    if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin read is not allowed.');
    return kit.send(res, 200, { ok: true, servers: await manager.listServers() });
  }

  if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');

  const readJson = async (): Promise<Record<string, unknown> | null> => {
    const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') {
      kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
      return null;
    }
    const raw = await kit.readBody(req, 128 * 1024);
    if (raw === null) {
      kit.fail(res, 413, 'payload_too_large', 'Request body is too large.');
      return null;
    }
    try {
      const p: unknown = JSON.parse(raw);
      if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('shape');
      return p as Record<string, unknown>;
    } catch {
      kit.fail(res, 400, 'bad_request', 'Body must be valid JSON.');
      return null;
    }
  };

  const refused = async (id: string) => !kit.isStdioUseAllowed(req) && (await manager.isStdio(id));

  if (path === '/api/mcp/servers' && req.method === 'POST') {
    const body = await readJson();
    if (!body) return;
    if (!kit.isStdioAllowed(req) && (body.transport === 'stdio' || (typeof body.id === 'string' && await manager.isStdio(body.id)))) {
      return kit.fail(res, 403, 'forbidden', 'Adding or editing local stdio MCP commands is restricted to this computer. Open SillyNexus at localhost on it, not through Tailscale or another proxy (or set SILLYNEXUS_ALLOW_REMOTE_MCP=1 to allow it remotely).');
    }
    if (body.transport === 'http' && typeof body.url === 'string') {
      try {
        const u = new URL(body.url.trim());
        const host = normalizeHost(u.hostname);
        const isLocalTarget = ['localhost', '127.0.0.1', '::1'].includes(host);
        if (isLocalTarget) {
          if (!kit.isStdioAllowed(req)) {
            return kit.fail(res, 403, 'forbidden', 'Targeting localhost HTTP MCP servers is restricted to this computer.');
          }
          const reqPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
          const ownPort = req.socket.localPort;
          if (ownPort && reqPort === ownPort) {
            return kit.fail(res, 400, 'invalid_mcp_server', 'An MCP server URL cannot target SillyNexus itself.');
          }
        }
      } catch { /* validateMcpServer handles malformed URL */ }
    }
    try {
      const server = await manager.saveServer(body as Partial<McpServerConfig>);
      return kit.send(res, 200, { ok: true, server, servers: await manager.listServers() });
    } catch (e) {
      return kit.fail(res, 400, 'invalid_mcp_server', e instanceof Error ? e.message : 'Invalid MCP server.');
    }
  }

  const mServer = /^\/api\/mcp\/servers\/([a-zA-Z0-9_-]{1,64})(?:\/(connect|disconnect))?$/.exec(path);
  if (mServer) {
    const id = mServer[1]!;
    const action = mServer[2];
    if (!action && req.method === 'DELETE') {
      const current = (await manager.listServers()).find((s) => s.id === id);
      if (current?.transport === 'stdio' && !kit.isStdioAllowed(req)) {
        return kit.fail(res, 403, 'forbidden', 'Removing local stdio MCP servers is restricted to this computer.');
      }
      const removed = await manager.removeServer(id);
      if (!removed) return kit.fail(res, 404, 'not_found', 'MCP server not found.');
      return kit.send(res, 200, { ok: true, servers: await manager.listServers() });
    }
    if (action === 'connect' && req.method === 'POST') {
      if (await refused(id)) return kit.fail(res, 403, 'forbidden', STDIO_REFUSED);
      try {
        const server = await manager.connect(id);
        return kit.send(res, 200, { ok: true, server, servers: await manager.listServers() });
      } catch (e) {
        return kit.fail(res, 502, 'mcp_connect_failed', e instanceof Error ? e.message : 'Could not connect.');
      }
    }
    if (action === 'disconnect' && req.method === 'POST') {
      await manager.disconnect(id);
      return kit.send(res, 200, { ok: true, servers: await manager.listServers() });
    }
    return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
  }

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  if (path === '/api/mcp/call' && req.method === 'POST') {
    const body = await readJson();
    if (!body) return;
    // Support single call OR parallel batch calls for maximum efficiency
    if (Array.isArray(body.calls)) {
      const calls = body.calls.slice(0, 8);
      const results = await Promise.all(calls.map(async (item) => {
        if (!item || typeof item !== 'object') return { ok: false as const, error: 'Invalid call entry.' };
        const c = item as Record<string, unknown>;
        if (typeof c.serverId !== 'string' || typeof c.tool !== 'string') return { ok: false as const, error: 'serverId and tool are required.' };
        const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? (c.args as Record<string, unknown>) : {};
        if (await refused(c.serverId)) return { ok: false as const, serverId: c.serverId, tool: c.tool, error: STDIO_REFUSED };
        try {
          const out = await manager.callTool(c.serverId, c.tool, args, ac.signal);
          return { ok: true as const, serverId: c.serverId, tool: c.tool, ...out };
        } catch (e) {
          return { ok: false as const, serverId: c.serverId, tool: c.tool, error: e instanceof Error ? e.message : 'MCP call failed.' };
        }
      }));
      return kit.send(res, 200, { ok: true, results });
    }
    if (typeof body.serverId !== 'string' || typeof body.tool !== 'string') {
      return kit.fail(res, 400, 'bad_request', 'serverId and tool are required.');
    }
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};
    if (await refused(body.serverId)) return kit.fail(res, 403, 'forbidden', STDIO_REFUSED);
    try {
      const out = await manager.callTool(body.serverId, body.tool, args, ac.signal);
      return kit.send(res, 200, { ok: true, ...out });
    } catch (e) {
      return kit.fail(res, 502, 'mcp_call_failed', e instanceof Error ? e.message : 'MCP tool call failed.');
    }
  }

  if (path === '/api/mcp/scaffold' && req.method === 'POST') {
    if (!kit.isStdioAllowed(req)) {
      return kit.fail(res, 403, 'forbidden', 'Building local Node.js MCP servers is restricted to this computer. Open SillyNexus at localhost on it, not through Tailscale or another proxy (or set SILLYNEXUS_ALLOW_REMOTE_MCP=1 to allow it remotely).');
    }
    const body = await readJson();
    if (!body) return;
    try {
      const out = await manager.scaffoldServer(body as unknown as ScaffoldMcpInput);
      return kit.send(res, 200, { ok: true, ...out });
    } catch (e) {
      return kit.fail(res, 400, 'mcp_scaffold_failed', e instanceof Error ? e.message : 'Could not scaffold MCP server.');
    }
  }

  if (path === '/api/mcp/read-resource' && req.method === 'POST') {
    const body = await readJson();
    if (!body) return;
    if (typeof body.serverId !== 'string' || typeof body.uri !== 'string') {
      return kit.fail(res, 400, 'bad_request', 'serverId and uri are required.');
    }
    if (await refused(body.serverId)) return kit.fail(res, 403, 'forbidden', STDIO_REFUSED);
    try {
      const out = await manager.readResource(body.serverId, body.uri, ac.signal);
      return kit.send(res, 200, { ok: true, ...out });
    } catch (e) {
      return kit.fail(res, 502, 'mcp_resource_failed', e instanceof Error ? e.message : 'Could not read MCP resource.');
    }
  }

  return kit.fail(res, 404, 'not_found', 'Unknown MCP route.');
}
