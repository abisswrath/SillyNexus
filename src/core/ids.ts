export function newId(prefix: string): string {
  let rnd: string;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    rnd = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    rnd = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    rnd = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  }
  return `${prefix}_${rnd}`;
}
