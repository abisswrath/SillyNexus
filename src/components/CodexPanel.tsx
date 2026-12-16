import { useEffect, useRef, useState } from 'react';
import type { CodexCategory, CodexEntry, CodexSuggestion, Story } from '../core/types.ts';
import { CODEX_CATEGORIES } from '../core/types.ts';
import { newId } from '../core/ids.ts';
import { uniqueSlug } from '../core/factory.ts';
import { Field } from './common.tsx';
import { cleanKeys, MAX_KEYS } from '../core/lore.ts';

type Update = (f: (s: Story) => Story) => void;

export function CodexPanel({ story, update }: { story: Story; update: Update }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const set = (id: string, p: Partial<CodexEntry>) => update((s) => ({ ...s, codex: s.codex.map((e) => (e.id === id ? { ...e, ...p } : e)) }));
  const suggestions = story.codexSuggestions ?? [];

  const acceptSuggestion = (sug: CodexSuggestion, openEditor: boolean) => {
    const id = newId('x');
    update((s) => ({
      ...s,
      // LOR-4: Added unpinned with keywords so the cached prefix never changes.
      codex: [...s.codex, {
        id,
        slug: uniqueSlug(s.codex, sug.title),
        title: sug.title,
        description: `From ${sug.chapterLabel}`,
        content: sug.content,
        category: sug.category,
        writable: true,
        origin: 'ai',
        pinned: false,
        revealed: true,
        keywords: sug.keywords,
      }],
      codexSuggestions: (s.codexSuggestions ?? []).filter((x) => x.id !== sug.id),
    }));
    if (openEditor) setOpen(id);
  };

  const ignoreSuggestion = (sug: CodexSuggestion) => {
    update((s) => ({
      ...s,
      codexSuggestions: (s.codexSuggestions ?? []).filter((x) => x.id !== sug.id),
      ignoredSuggestions: [...new Set([...(s.ignoredSuggestions ?? []), sug.title])],
    }));
  };

  const needle = q.trim().toLowerCase();
  const shown = story.codex.filter((e) => !needle || `${e.title} ${e.slug} ${e.description} ${e.content}`.toLowerCase().includes(needle));
  const groups = CODEX_CATEGORIES.map((cat) => ({ cat, items: shown.filter((e) => e.category === cat) })).filter((g) => g.items.length);
  return (
    <div className="stack">
      {suggestions.length > 0 && (
        <section className="card stack" aria-label="Codex suggestions">
          <h3>Suggested from chapters ({suggestions.length})</h3>
          <p className="hint">Nothing enters your codex without your click. Added entries stay unpinned with keywords, so prompt caching stays intact.</p>
          {suggestions.map((sug) => (
            <div key={sug.id} className="stack tight" style={{ paddingTop: 8, borderTop: '1px solid var(--line)' }}>
              <div className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span><strong>{sug.title}</strong> <span className="tag">{sug.category}</span> <span className="hint">· {sug.chapterLabel}</span></span>
              </div>
              <p className="note">{sug.content}</p>
              {sug.keywords.length > 0 && <p className="hint">Keywords: {sug.keywords.join(', ')}</p>}
              <div className="row tight">
                <button type="button" className="small-btn" onClick={() => acceptSuggestion(sug, false)}>Add</button>
                <button type="button" className="ghost small-btn" onClick={() => acceptSuggestion(sug, true)}>Edit</button>
                <button type="button" className="ghost small-btn" onClick={() => ignoreSuggestion(sug)}>Ignore</button>
              </div>
            </div>
          ))}
        </section>
      )}
      <p className="note">
        Entries are reference text you write and edit. Pinned entries are sent to the narrator in full with every request. An unpinned entry with trigger words is sent once, with the message that mentions one of them (yours or the latest reply), and stays in the story history from then on; it is sent again only after that part of the story leaves the context. Other entries stay here for you.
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
                {e.pinned ? <span className="tag">pinned</span> : e.keywords?.length ? <span className="tag">keywords</span> : null}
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
                <Field label="Content"><textarea rows={6} value={e.content} onChange={(ev) => set(e.id, { content: ev.target.value })} /></Field>
                {!e.pinned && <KeysField keys={e.keywords ?? []} onChange={(keywords) => set(e.id, { keywords })} />}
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

/** Comma-separated trigger words. The typed text stays as is while editing; the cleaned list is saved. */
function KeysField({ keys, onChange }: { keys: string[]; onChange: (keys: string[]) => void }) {
  const joined = keys.join(', ');
  const [draft, setDraft] = useState(joined);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(joined);
  }, [joined]);
  return (
    <Field label="Trigger words" hint={`Comma-separated, up to ${MAX_KEYS}. Whole words, any capitalisation. Without any, the entry is only sent when pinned.`}>
      <input
        value={draft}
        placeholder="e.g. Marrow Quay, the Lantern Guild"
        onFocus={() => { focused.current = true; }}
        onChange={(ev) => { setDraft(ev.target.value); onChange(cleanKeys(ev.target.value)); }}
        onBlur={() => { focused.current = false; setDraft(cleanKeys(draft).join(', ')); }}
      />
    </Field>
  );
}
