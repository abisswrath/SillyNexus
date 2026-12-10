// Runs the browser suite in parallel shards. Each shard starts its own test server on its own ports with its own
// temporary data folder (see tests/browser/server.ts), so shards never share state.
//
//   npm run test:browser:parallel                 4 shards (SN_BROWSER_SHARDS to change), full build first
//   npm run test:browser:parallel -- sheets.pw.ts  extra arguments go to every shard (files, --grep…)
//   SN_SKIP_BUILD=1 …                             reuse the existing dist/ after a test-only change
import { spawn } from 'node:child_process';
import { createWriteStream, readFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';

const shards = Math.max(1, Number(process.env.SN_BROWSER_SHARDS) || Math.min(4, Math.floor(availableParallelism() / 3) || 1));
const basePort = Number(process.env.SN_TEST_BASE_PORT) || 5300;
const extra = process.argv.slice(2);
const cli = join('node_modules', '@playwright', 'test', 'cli.js');

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: opts.log ? ['ignore', 'pipe', 'pipe'] : 'inherit', env: { ...process.env, ...opts.env }, shell: opts.shell ?? false });
    if (opts.log) {
      const out = createWriteStream(opts.log);
      child.stdout.pipe(out);
      child.stderr.pipe(out);
    }
    child.on('close', (code) => resolve(code ?? 1));
  });
}

if (!process.env.SN_SKIP_BUILD) {
  const code = await run('npm', ['run', 'build'], { shell: true });
  if (code !== 0) process.exit(code);
}

const started = Date.now();
console.log(`Browser suite: ${shards} shards in parallel…`);
const results = await Promise.all(Array.from({ length: shards }, async (_, i) => {
  const log = join(tmpdir(), `sillynexus-shard-${i + 1}-of-${shards}-${process.pid}.log`);
  const code = await run(process.execPath, [cli, 'test', `--shard=${i + 1}/${shards}`, '--reporter=line', ...extra], {
    log,
    // Each shard compiles tests into its own cache; a shared one collides on Windows (EPERM).
    env: { SN_TEST_PORT: String(basePort + i * 2), SN_TEST_PROVIDER_PORT: String(basePort + i * 2 + 1), PWTEST_CACHE_DIR: join(tmpdir(), `sillynexus-pw-cache-${i + 1}`) },
  });
  console.log(`  shard ${i + 1}/${shards} finished (${code === 0 ? 'ok' : 'failures'}) · ${log}`);
  return { i, code, log };
}));

let failed = false;
for (const { i, code, log } of results) {
  const text = readFileSync(log, 'utf8');
  const totals = text.match(/^\s+\d+ (passed|failed|flaky|skipped|did not run).*$/gm) ?? [];
  const names = text.match(/^\s{4}tests[\\/]browser[\\/].*$/gm) ?? [];
  console.log(`\nShard ${i + 1}/${shards}: ${totals.map((t) => t.trim()).join(', ') || `exit ${code}`}`);
  for (const n of names) console.log(`  ✗ ${n.trim()}`);
  if (code !== 0) failed = true;
}
console.log(`\nDone in ${Math.round((Date.now() - started) / 60000 * 10) / 10} min.`);
process.exit(failed ? 1 : 0);
