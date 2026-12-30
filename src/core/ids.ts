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

/** A short fingerprint, to know later whether a value has changed. */
export const mark = (value: unknown): string => fnv1a(JSON.stringify(value));

export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
