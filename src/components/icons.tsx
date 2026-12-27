/** Small outline icons drawn with currentColor. Decorative: the owning control carries the accessible name. */
export type IconKind = 'branch' | 'settings' | 'models' | 'scene' | 'story' | 'close' | 'plus' | 'theater' | 'studio' | 'users' | 'changelog'
  | 'library' | 'writing' | 'systems' | 'packs' | 'gallery' | 'connection' | 'back' | 'collapse' | 'next' | 'retry'
  | 'quote' | 'emphasis' | 'expand' | 'shrink' | 'send' | 'erase' | 'inspect' | 'import' | 'lock';

const PATHS: Record<IconKind, string> = {
  branch: 'M7 8.5v7M7 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM17 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 0c0 4-3 5.5-7.6 7',
  library: 'M4 4v16M8 4v16m4-16v16m3-15 4-1 3 15-4 1zM4 8h4m-4 8h4',
  writing: 'm4 20 5-1L21 7l-4-4L5 15zM14 6l4 4M5 15l4 4m4 1h7',
  systems: 'M3 6h6v5H3zM15 13h6v5h-6zM9 8.5h7a2 2 0 0 1 2 2V13M6 11v2.5a2 2 0 0 0 2 2h7',
  packs: 'm12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
  gallery: 'M7 4h14v13H7zM3 8v13h14M7 14l4-4 3 3 2-2 5 5M17 7h.1',
  connection: 'm13 6 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0m0 4-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0',
  back: 'm15 5-7 7 7 7',
  lock: 'M5 10h14v11H5zm3 0V7a4 4 0 0 1 8 0v3m-4 4v3',
  collapse: 'M3 4h18v16H3zM9 4v16m7-11-3 3 3 3',
  next: 'm5 6 6 6-6 6m9-12 6 6-6 6',
  retry: 'M4 4v6h6M4 10a8 8 0 1 1 .6 6',
  quote: 'M5 6h5v6c0 3-1 5-4 6m-1-6V6m0 6h5m4-6h5v6c0 3-1 5-4 6m-1-6V6m0 6h5',
  emphasis: 'M12 4v16M5 8l14 8M5 16l14-8',
  expand: 'M14 4h6v6M20 4l-7 7M4 14v6h6m-6 0 7-7',
  shrink: 'M20 4l-6 6m6 0h-6V4M4 20l6-6m-6 0h6v6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  erase: 'M9 5h12v14H9l-6-7zm3 4 6 6m0-6-6 6',
  inspect: 'M4 19V9m5 10V5m5 14v-6m5 6V3',
  import: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 4.5v5M8 14.5v5',
  models: 'M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3ZM4 7.5l8 4.5 8-4.5M12 12v9',
  scene: 'M4 5h16v14H4zM4 15l4.5-4.5L13 15l2.5-2.5L20 17M15.5 8.5h.01',
  story: 'M5 4.5h9.5A3.5 3.5 0 0 1 18 8v11.5H8.5A3.5 3.5 0 0 1 5 16V4.5ZM5 16a3.5 3.5 0 0 1 3.5-3.5H18M9 8h5',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  theater: 'M3 5h18v14H3zM3 14h18M8 14v5',
  studio: 'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9Z',
  users: 'M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM20 19v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 3.2a3.5 3.5 0 0 1 0 6.6',
  changelog: 'M4 6h16M4 12h10M4 18h7M17 11v6l3 2M17 11a5 5 0 1 0 5 5',
};

export function Icon({ kind, size = 20 }: { kind: IconKind; size?: number }) {
  return (
    <svg className="ui-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[kind]} />
    </svg>
  );
}
