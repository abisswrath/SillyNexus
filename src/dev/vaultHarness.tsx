// Development-only visual harness for the vault UI. Served by `vite` at /src/dev/vault-harness.html;
// never imported by production code and not part of the build input. All data here is synthetic.
import { useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { Story } from '../core/types.ts';
import type { MigrationOutcome, SaveStatus, VaultController, VaultResult, VaultSnapshot } from '../core/vaultTypes.ts';
import { DEFAULT_PROMPTS, defaultPlay } from '../core/defaults.ts';
import { defaultRpg } from '../core/factory.ts';
import { StoriesPanel } from '../components/StoriesPanel.tsx';
import { HeaderMeter } from '../components/HeaderMeter.tsx';
import { RecoveryKeyDialog, SaveIndicator } from '../components/VaultDialog.tsx';
import { ChangePasswordDialog, ConflictDialog, ConfirmDialog, MigrationDialog, SetPasswordDialog, UnlockDialog } from '../components/VaultFlows.tsx';
import '../styles.css';

const day = 86_400_000;
const now = Date.UTC(2026, 10, 13, 18, 30);

function story(title: string): Story {
  return {
    id: 's-harness', title, engine: 'api', premise: 'Synthetic harness premise.', prompts: { ...DEFAULT_PROMPTS },
    scene: { time: 'dusk', scenery: 'harbor' }, cast: [], turns: [],
    codex: [], rpg: defaultRpg(false), chapters: [], play: defaultPlay(true),
    backgrounds: [], foregrounds: [], createdAt: now - 9 * day, updatedAt: now,
  };
}

const library: VaultSnapshot['library'] = [
  { id: 's-a', title: 'Rain at the observatory', createdAt: now - 20 * day, updatedAt: now - day, stored: 'both', sync: 'synced', readable: [] },
  { id: 's-b', title: 'The lantern-keeper of Hollow Pier, a very long synthetic title that must wrap cleanly', createdAt: now - 40 * day, updatedAt: now - 3 * day, stored: 'device', sync: 'pending', readable: [{ kind: 'browser-library' }, { kind: 'browser-media', count: 3 }] },
  { id: 's-c', title: 'Glass orchard', createdAt: now - 5 * day, updatedAt: now - 2 * day, stored: 'server', sync: 'conflict', readable: [] },
];
const legacy: VaultSnapshot['legacy'] = [
  { id: 'l-a', title: 'Old harbour tale', updatedAt: now - 60 * day, sources: ['browser', 'server'], turns: 42, images: 5, missingImages: 1, protectedCopy: false },
  { id: 'l-b', title: 'Winter archive', updatedAt: now - 90 * day, sources: ['browser'], turns: 7, images: 0, missingImages: 0, protectedCopy: false },
  { id: 's-b', title: 'The lantern-keeper of Hollow Pier', updatedAt: now - 50 * day, sources: ['browser'], turns: 12, images: 3, missingImages: 0, protectedCopy: true },
];

const params = new URLSearchParams(location.search);
const view = params.get('view') ?? 'library';
const empty = view === 'empty' || view === 'insecure' || view === 'loading';
let snapshot: VaultSnapshot = {
  secure: view !== 'insecure',
  ready: view !== 'loading',
  remote: 'on',
  listed: true,
  library: empty ? [] : library,
  legacy: empty ? [] : legacy,
  conflicts: empty ? [] : [{ name: 's-c.conflict-1763058000000.json', id: 's-c', title: 'Glass orchard', readable: false }],
  open: null,
  busy: null,
  sync: { state: 'idle', at: now },
};
const listeners = new Set<() => void>();
const fail = async (): Promise<VaultResult<never>> => ({ ok: false, code: 'unsupported', message: 'The development harness does not store anything.' });
const outcomes: MigrationOutcome[] = [
  { id: 'l-a', title: 'Old harbour tale', ok: true, verified: true, message: 'Sealed, reopened and compared: text and 4 images match. 1 referenced image was missing.', readable: [{ kind: 'browser-library' }, { kind: 'browser-media', count: 4 }, { kind: 'server-file' }] },
  { id: 'l-b', title: 'Winter archive', ok: false, verified: false, message: 'The server copy changed during migration; nothing was replaced.', readable: [{ kind: 'browser-library' }] },
];
const controller = new Proxy({} as VaultController, {
  get(_t, prop) {
    if (prop === 'subscribe') return (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
    if (prop === 'getSnapshot') return () => snapshot;
    if (prop === 'unlock') return async () => ({ ok: false, code: 'wrong-password', message: 'That password does not unlock this story.' });
    if (prop === 'migrate') return async () => { await new Promise((r) => setTimeout(r, 400)); return { ok: true, value: { outcomes } }; };
    if (prop === 'removeReadable') return async () => ({ ok: true, value: undefined });
    if (prop === 'previewConflict') return async () => ({ ok: true, value: { title: 'Glass orchard', updatedAt: now - 2 * day, turns: 31, readable: false } });
    return fail;
  },
});
const update = (next: Partial<VaultSnapshot>) => { snapshot = { ...snapshot, ...next }; listeners.forEach((l) => l()); };
(window as unknown as { harness: unknown }).harness = { update };

const noop = async () => null;
const KEY = 'SNRK-7Q4M-2XWD-9HJC-PL3T-8VBA-K6EZ-RN5F';

function Reader({ save, newer }: { save: SaveStatus; newer: boolean }) {
  return (
    <div className="app reader">
      <header className="bar reader-bar">
        <button type="button" className="ghost library-back" aria-label="Open stories" title="Stories">‹</button>
        <h1 className="reader-title">Rain at the observatory</h1>
        <HeaderMeter story={story('Rain at the observatory')} onOpen={() => undefined} />
        <SaveIndicator save={save} onRetry={() => undefined} />
        <button type="button" className="ghost lock-open" aria-label="Lock story" title="Lock story"><span aria-hidden="true">🔒</span><span className="lock-text"> Lock</span></button>
        <button type="button" className="ghost models-open">Models</button>
        <button type="button" className="ghost settings-open">Settings</button>
      </header>
      {newer && (
        <div className="newer-banner" role="status">
          <span>A newer version of this story was saved in another tab or device.</span>
          <button type="button" className="ghost">Reload</button>
        </div>
      )}
      <p className="note vault-notice" role="status">You signed out, so the open story was locked.</p>
    </div>
  );
}

function Harness() {
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [key, setKey] = useState<string | null>(view === 'recovery' ? KEY : null);
  if (view.startsWith('reader-')) {
    const state = view.slice(7) as SaveStatus['state'];
    return <Reader save={{ state, message: state === 'failed' ? 'Browser storage is full.' : undefined }} newer={state === 'saved'} />;
  }
  const entry = library[1]!;
  return (
    <div className="app">
      <header className="bar"><h1>SillyNexus</h1><nav className="tabs" aria-label="Panels"><button type="button" className="tab">Settings</button></nav></header>
      <main className="welcome">
        <StoriesPanel snap={snap} controller={controller} endpoint="http://127.0.0.1" buildStory={(t) => story(t)} onOpened={() => undefined} showRecoveryKey={(k) => setKey(k)} busy={false} />
      </main>
      {view === 'unlock' && <UnlockDialog title={entry.title} onSubmit={async () => 'That password does not unlock this story.'} onClose={() => undefined} />}
      {view === 'change' && <ChangePasswordDialog title="Rain at the observatory" onSubmit={noop} onClose={() => undefined} />}
      {view === 'duplicate' && <SetPasswordDialog title="Duplicate story" intro="The copy is a separate story with its own new password." submitLabel="Duplicate" onSubmit={noop} onClose={() => undefined} />}
      {view === 'import' && (
        <SetPasswordDialog title="Import stories" submitLabel="Import and protect" onSubmit={noop} onClose={() => undefined}>
          <div className="note" data-testid="import-summary"><p>2 stories, 3 images ready to import.</p><ul><li>Image “harbour-night” is a placeholder; add the file later in the Gallery.</li></ul></div>
        </SetPasswordDialog>
      )}
      {view === 'delete' && <ConfirmDialog title={`Delete “${entry.title}”?`} danger confirmLabel="Delete story" body={<p className="warn">The protected story and its images are permanently deleted from this device and, when signed in, from the server. Without a backup this cannot be undone.</p>} onConfirm={noop} onClose={() => undefined} />}
      {view === 'migrate' && <MigrationDialog legacy={legacy.filter((l) => !l.protectedCopy)} remoteOn initialIds={['l-a', 'l-b']} migrate={(...a) => controller.migrate(...a)} removeReadable={(...a) => controller.removeReadable(...a)} progress={null} onClose={() => undefined} />}
      {view === 'conflict' && <ConflictDialog preview={{ ok: true, value: { title: 'Glass orchard', updatedAt: now - 2 * day, turns: 31, readable: true } }} onResolve={noop} onClose={() => undefined} />}
      {key && <RecoveryKeyDialog recoveryKey={key} label="It unlocks “Rain at the observatory”." onDone={() => setKey(null)} />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
