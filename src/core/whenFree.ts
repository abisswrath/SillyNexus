import type { VaultResult } from './vaultTypes.ts';

/** Another protected operation, such as an automatic sync, may hold the vault for a moment. Waits for it, up to two minutes. */
export async function whenFree<T>(run: () => Promise<VaultResult<T>>): Promise<VaultResult<T>> {
  for (let i = 0; ; i++) {
    const r = await run();
    if (r.ok || r.code !== 'busy' || i >= 240) return r;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
