import { useState } from 'react';
import { markUrl } from './modelBrands.ts';
import './ModelBadge.css';

function emblem(id: string): string {
  let seed = 2166136261;
  for (const c of id) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619) >>> 0;
  const hue = seed % 360;
  let path = 'M10 10h4v4h-4z';
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
    if (!(seed & (1 << (y * 3 + x)))) continue;
    for (const col of x === 2 ? [2] : [x, 4 - x]) path += `M${2 + col * 4} ${2 + y * 4}h4v4h-4z`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="hsl(${hue},38%,22%)"/><path d="${path}" fill="hsl(${hue},78%,80%)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The adjacent model/provider name labels the mark; never contacts a third-party image host. */
export function ModelBadge({ id, owner, small = false }: { id: string; owner?: string | null; small?: boolean }) {
  const logo = markUrl(id, owner);
  const [failed, setFailed] = useState<string | null>(null);
  const real = logo && logo !== failed;
  return <img alt="" aria-hidden="true" loading="lazy" decoding="async" width={small ? 24 : 48} height={small ? 24 : 48}
    className={`model-badge${small ? ' small' : ''}${real ? ' logo' : ''}`} src={real ? logo : emblem(id)}
    onError={real ? () => setFailed(logo) : undefined} />;
}
