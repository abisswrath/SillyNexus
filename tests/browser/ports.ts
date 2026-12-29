/** Each worker plays against its own app and provider, so tests that run at the same time share nothing. */
const BASE = Number(process.env.SN_TEST_BASE_PORT) || 5193;
export const portsOf = (worker: number) => ({ SN_TEST_PORT: String(BASE + worker * 2), SN_TEST_PROVIDER_PORT: String(BASE + worker * 2 + 1) });
export const mine = portsOf(Number(process.env.TEST_PARALLEL_INDEX) || 0);
