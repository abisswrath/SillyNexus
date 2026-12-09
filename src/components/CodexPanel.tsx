import { useState } from 'react';
import type { CodexCategory, CodexEntry, Story } from '../core/types.ts';
import { CODEX_CATEGORIES } from '../core/types.ts';
import { newId } from '../core/ids.ts';
import { uniqueSlug } from '../core/factory.ts';
import { Field } from './common.tsx';

type Update = (f: (s: Story) => Story) => void;

export function CodexPanel({ story, update }: { story: Story; update: Update }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const set = (id: string, p: Partial<CodexEntry>) => update((s) => ({ ...s, codex: s.codex.map((e) => (e.id === id ? { ...e, ...p } : e)) }));
  const needle = q.trim().toLowerCase();
  const shown = story.codex.filter((e) => !needle || `${e.title} ${e.slug} ${e.description} ${e.content}`.toLowerCase().includes(needle));
  const groups = CODEX_CATEGORIES.map((cat) => ({ cat, items: shown.filter((e) => e.category === cat) })).filter((g) => g.items.length);
  return (
    <div className="stack">
      <p className="note">
        Pinned entries always travel in the cached system prompt. Unpinned entries with keywords are injected automatically only when those words appear in recent turns (zero extra API calls).
      </p>
      <div className="row tight">
        <input type="search" aria-label="Search the codex" placeholder="Search titles and text" value={q} onChange={(e) => setQ(e.target.value)} />
        <button
          type="button"
          className="ghost small-btn"
          disabled={story.codex.length >= 300}
          onClick={() => {
            const id = newId('x');
            update((s) => ({
              ...s,
              codex: [...s.codex, { id, slug: uniqueSlug(s.codex, 'New entry'), title: 'New entry', description: '', content: '', category: 'lore', writable: true, origin: 'author', pinned: false, revealed: true }],
            }));
            setOpen(id);
            setQ('');
          }}
        >
          New entry
        </button>
      </div>
      {groups.length === 0 && <p className="hint">{story.codex.length ? 'No entries match.' : 'The codex is empty.'}</p>}
      {groups.map((g) => (
        <section key={g.cat} className="stack codex-group">
          <h3 className="cat-head">{g.cat} <span className="count">{g.items.length}</span></h3>
          {g.items.map((e) => (
            <details key={e.id} className="codex-entry" open={open === e.id} onToggle={(ev) => (ev.currentTarget.open ? setOpen(e.id) : open === e.id && setOpen(null))}>
              <summary>
                <span className="codex-title">{e.title || 'Untitled'}</span>
                {e.pinned && <span className="tag">pinned</span>}
                {!e.pinned && !!e.keywords?.length && <span className="tag ai">lorebook · {e.keywords.length}</span>}
                <span className="desc">{e.description}</span>
              </summary>
              <div className="stack">
                <div className="row">
                  <Field label="Title"><input value={e.title} maxLength={160} onChange={(ev) => set(e.id, { title: ev.target.value })} /></Field>
                  <Field label="Category">
                    <select value={e.category} onChange={(ev) => set(e.id, { category: ev.target.value as CodexCategory })}>
                      {CODEX_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </Field>
                </div>
                <Field label="Slug" hint="A short unique id for this entry.">
                  <input className="mono" value={e.slug} maxLength={60} onChange={(ev) => set(e.id, { slug: ev.target.value.toLowerCase().replace(/[^\w-]/g, '-') })} />
                </Field>
                <Field label="Note" hint="A short label for this list. It is not sent to the narrator."><input value={e.description} maxLength={240} onChange={(ev) => set(e.id, { description: ev.target.value })} /></Field>
                <Field label="Keywords (optional, comma-separated)" hint="When unpinned, this entry activates automatically whenever any keyword appears in the last 3 turns or your input.">
                  <input
                    value={(e.keywords ?? []).join(', ')}
                    placeholder="e.g. iron guild, archivist, ember gate"
                    onChange={(ev) => {
                      const kws = ev.target.value.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 20);
                      set(e.id, { keywords: kws.length ? kws : undefined });
                    }}
                  />
                </Field>
                <Field label="Content"><textarea rows={6} value={e.content} onChange={(ev) => set(e.id, { content: ev.target.value })} /></Field>
                <div className="row tight wrap">
                  <label className="check"><input type="checkbox" checked={e.pinned} onChange={(ev) => set(e.id, { pinned: ev.target.checked })} /> Pinned (sent in full)</label>
                </div>
                <button type="button" className="ghost danger small-btn" onClick={() => update((s) => ({ ...s, codex: s.codex.filter((x) => x.id !== e.id) }))}>Delete entry</button>
              </div>
            </details>
          ))}
        </section>
      ))}
    </div>
  );
}
