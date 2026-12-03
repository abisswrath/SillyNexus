import { useCallback, useEffect, useRef, useState } from 'react';
import type { Story } from '../core/types.ts';
import { LAB_PRIVACY_NOTE } from '../core/labTypes.ts';
import type { LabSummary } from '../core/labTypes.ts';
import { MAX_IMPORT_BYTES } from '../core/storage.ts';
import { fromBase64 } from '../core/media.ts';
import type { ImportedVaults, ImportInput, ImportOptions, VaultResult } from '../core/vaultTypes.ts';
import { deleteLabStory, labLogUrl, labTranscriptUrl, listLab, putLabMedia, putLabStory, getLabStory } from '../api.ts';
import { Field } from './common.tsx';
import { ConfirmDialog } from './VaultFlows.tsx';
import { ImportPackageDialog } from './ImportPackageDialog.tsx';
import type { PreparedImport } from './ImportPackageDialog.tsx';

interface Props {
  endpoint: string;
  buildStory: (title: string, premise: string, opening: string, media: boolean) => Story;
  /** Opens a lab story in the reader. */
  onOpen: (id: string) => void;
  busy: boolean;
  /** Signed in to this server. Lab stories live there, so nothing is requested before. */
  remote: boolean;
}

const date = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Stores imported stories readable on the server, with their images. */
async function importIntoLab(input: ImportInput, opts?: ImportOptions): Promise<VaultResult<ImportedVaults>> {
  const ids: string[] = [];
  const outcomes: NonNullable<ImportedVaults['outcomes']> = [];
  const total = input.stories.length;
  for (let i = 0; i < total; i++) {
    const story = input.stories[i]!;
    const at = { story: i + 1, stories: total };
    const media = input.media.filter((m) => m.id);
    opts?.onProgress?.({ step: 'save-images', status: 'running', ...at, done: 0, total: media.length });
    const made = await putLabStory(story.id, story, null);
    if (!made.ok) return { ok: false, code: 'invalid-input', message: made.message };
    let n = 0;
    for (const m of media) {
      const bytes = fromBase64(m.data);
      if (!bytes) return { ok: false, code: 'invalid-input', message: 'An image in this file could not be read. Nothing more was imported.' };
      const r = await putLabMedia(story.id, m.id, bytes);
      if (!r.ok) return { ok: false, code: 'invalid-input', message: r.message };
      opts?.onProgress?.({ step: 'save-images', status: 'running', ...at, done: ++n, total: media.length });
    }
    opts?.onProgress?.({ step: 'save-images', status: 'done', ...at, done: n, total: media.length });
    opts?.onProgress?.({ step: 'save-story', status: 'done', ...at });
    opts?.onProgress?.({ step: 'verify', status: 'running', ...at });
    const back = await getLabStory(story.id);
    if (!back.ok || back.media.length < new Set(media.map((m) => m.id)).size) {
      return { ok: false, code: 'invalid-input', message: 'The lab copy did not read back completely.' };
    }
    opts?.onProgress?.({ step: 'verify', status: 'done', ...at });
    ids.push(story.id);
    outcomes.push({ id: story.id, images: n, verified: true, upload: 'done' });
  }
  return { ok: true, value: { ids, outcomes } } as VaultResult<ImportedVaults>;
}

/** The Test lab: password-less, readable stories with a full server-side log. */
export function LabSection({ buildStory, endpoint, onOpen, busy, remote }: Props) {
  const [stories, setStories] = useState<LabSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [premise, setPremise] = useState('');
  const [opening, setOpening] = useState('');
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState<{ kind: 'import'; file?: File; prepared?: PreparedImport } | { kind: 'delete'; entry: LabSummary } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const r = await listLab();
    if (r.ok) { setStories(r.stories); setError(null); } else setError(r.message);
  }, []);
  useEffect(() => { if (remote) void refresh(); }, [remote, refresh]);

  const create = async () => {
    if (!title.trim() || !premise.trim()) return;
    setCreating(true);
    setMsg(null);
    const story = buildStory(title.trim(), premise.trim(), opening.trim(), false);
    const r = await putLabStory(story.id, story, null);
    setCreating(false);
    if (!r.ok) return setMsg(r.message);
    setTitle(''); setPremise(''); setOpening('');
    await refresh();
    onOpen(story.id);
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setMsg(null);
    if (f.size > MAX_IMPORT_BYTES) return setMsg('That file is too large to import.');
    if (/\.zip$/i.test(f.name) || f.type.includes('zip')) return setDialog({ kind: 'import', file: f });
    try {
      const { parseStoryImport } = await import('../core/storyImport.ts');
      const r = parseStoryImport(await f.text(), undefined, endpoint);
      if (!r.ok) return setMsg(`${r.reason}${r.errors.length ? ` ${r.errors.slice(0, 3).join(' ')}` : ''}`);
      setDialog({ kind: 'import', prepared: { stories: r.stories, media: r.media, warnings: r.warnings } });
    } catch {
      setMsg('That file could not be read.');
    }
  };

  return (
    <section className="card lab-section" aria-label="Test lab" data-testid="lab-section">
      <h3>Test lab</h3>
      <p className="note" data-testid="lab-privacy">{LAB_PRIVACY_NOTE}</p>
      {!remote && <p className="hint">Lab stories live on this server. Sign in to it to use the lab.</p>}
      {error && <p className="warn" role="alert">{error}</p>}
      {stories && stories.length === 0 && <p className="hint">No lab stories yet.</p>}
      <ul className="plain lab-list">
        {(stories ?? []).map((s) => (
          <li key={s.id} className="lab-card" data-testid="lab-card">
            <div className="lab-card-head"><strong>{s.title || 'Untitled'}</strong></div>
            <div className="hint">{s.turns} {s.turns === 1 ? 'turn' : 'turns'} · updated {date(s.updatedAt)} · story {kb(s.bytes)} · log {kb(s.logBytes)}{s.rawStopped ? ' · raw capture stopped' : ''}</div>
            <div className="row tight wrap">
              <button type="button" disabled={busy} onClick={() => onOpen(s.id)}>Open</button>
              <a className="ghost button" href={labTranscriptUrl(s.id)} target="_blank" rel="noreferrer">Transcript</a>
              <a className="ghost button" href={labLogUrl(s.id)} download={`${s.id}.log.jsonl`}>Download log</a>
              <button type="button" className="ghost" onClick={() => setDialog({ kind: 'delete', entry: s })}>Delete…</button>
            </div>
          </li>
        ))}
      </ul>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Field label="Lab story title"><input value={title} onChange={(e) => setTitle(e.target.value)} data-testid="lab-title" /></Field>
        <Field label="Premise"><textarea rows={3} value={premise} onChange={(e) => setPremise(e.target.value)} data-testid="lab-premise" /></Field>
        <Field label="Opening (optional)"><textarea rows={2} value={opening} onChange={(e) => setOpening(e.target.value)} data-testid="lab-opening" /></Field>
        <div className="row tight wrap">
          <button type="submit" disabled={!remote || creating || busy || !title.trim() || !premise.trim()} data-testid="lab-create">{creating ? 'Creating…' : 'New lab story'}</button>
          <button type="button" className="ghost" disabled={!remote || busy} onClick={() => file.current?.click()} data-testid="lab-import">Import into lab…</button>
          <input ref={file} type="file" accept="application/json,.json,application/zip,application/x-zip-compressed,.zip" hidden data-testid="lab-file" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </form>
      {msg && <p className="warn" role="status">{msg}</p>}
      {dialog?.kind === 'import' && (
        <ImportPackageDialog
          endpoint={endpoint}
          lab
          file={dialog.file}
          prepared={dialog.prepared}
          onClose={() => setDialog(null)}
          importStories={importIntoLab}
          onImported={() => { setDialog(null); void refresh(); }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete lab story “${dialog.entry.title}”?`}
          confirmLabel="Delete" danger
          onClose={() => setDialog(null)}
          body={<p className="warn">This permanently deletes the story, its images and its log from the server.</p>}
          onConfirm={async () => {
            const r = await deleteLabStory(dialog.entry.id);
            if (!r.ok) return r.message;
            setDialog(null);
            await refresh();
            return null;
          }}
        />
      )}
    </section>
  );
}
