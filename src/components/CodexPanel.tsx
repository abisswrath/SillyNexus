import { useEffect, useRef, useState } from 'react';
import type { CodexCategory, CodexEntry, CodexSuggestion, Story } from '../core/types.ts';
import { CODEX_CATEGORIES } from '../core/types.ts';
import { newId } from '../core/ids.ts';
import { uniqueSlug } from '../core/factory.ts';
import { Field, handleTablistKeyDown } from './common.tsx';
import { cleanKeys, MAX_KEYS, resolveCodexUser } from '../core/lore.ts';
import { estimateTokens } from '../core/prompts.ts';
import './CodexPanel.css';

type Update = (f: (s: Story) => Story) => void;
type CategoryFilter = 'all' | CodexCategory;

const ORDERED_CATEGORIES: readonly CodexCategory[] = [
  'quest', 'achievement', 'record', 'lore', 'character', 'location', 'faction', 'item', 'event', 'rule', 'creature', 'ability',
];

function entryTokens(e: Pick<CodexEntry, 'title' | 'content'>): number {
  return estimateTokens(`### ${e.title}\n${e.content.trim()}`);
}

export function CodexPanel({ story, update }: { story: Story; update: Update }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [catFilter, setCatFilter] = useState<CategoryFilter>('all');
  const [viewMode, setViewMode] = useState<'author' | 'player'>('author');
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});
  const set = (id: string, p: Partial<CodexEntry>) => update((s) => ({ ...s, codex: s.codex.map((e) => (e.id === id ? { ...e, ...p } : e)) }));
  const suggestions = story.codexSuggestions ?? [];
  const protagName = story.cast.find((c) => c.isPlayer)?.name?.trim() || undefined;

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
        writable: false,
        origin: 'ai',
        pinned: false,
        revealed: true,
        keywords: sug.keywords,
      }],
      codexSuggestions: (s.codexSuggestions ?? []).filter((x) => x.id !== sug.id),
    }));
    if (openEditor) {
      setViewMode('author');
      setOpen(id);
    }
  };

  const ignoreSuggestion = (sug: CodexSuggestion) => {
    update((s) => ({
      ...s,
      codexSuggestions: (s.codexSuggestions ?? []).filter((x) => x.id !== sug.id),
      ignoredSuggestions: [...new Set([...(s.ignoredSuggestions ?? []), sug.title])],
    }));
  };

  const totalEntries = story.codex.length;
  const discoveredCount = story.codex.filter((e) => !(e.unlockable && !e.revealed)).length;
  const alwaysInContextTokens = story.codex
    .filter((e) => e.pinned)
    .reduce((sum, e) => sum + entryTokens(e), 0);

  const presentCategories = ORDERED_CATEGORIES.filter((cat) => story.codex.some((e) => e.category === cat));
  const tabIds: CategoryFilter[] = ['all', ...presentCategories];

  const needle = q.trim().toLowerCase();
  const shown = story.codex.filter((e) => {
    if (catFilter !== 'all' && e.category !== catFilter) return false;
    if (!needle) return true;
    const isLockedInPlayer = viewMode === 'player' && ((e.unlockable && !e.revealed) || e.hiddenFromPlayer);
    const searchable = isLockedInPlayer
      ? `${e.hiddenFromPlayer ? e.title : '???'} ${e.lockedHint ?? ''}`
      : `${e.title} ${e.slug} ${e.description} ${e.content} ${(e.keywords ?? []).join(' ')} ${viewMode === 'author' ? e.callWhen ?? '' : ''}`;
    return searchable.toLowerCase().includes(needle);
  });

  const groups = ORDERED_CATEGORIES
    .map((cat) => ({ cat, items: shown.filter((e) => e.category === cat) }))
    .filter((g) => g.items.length);

  return (
    <div className="stack codex-v2">
      <div className="codex-header-bar">
        <div className="codex-stats">
          <span className="codex-stat-pill">{discoveredCount}/{totalEntries} discovered</span>
          <span className="codex-stat-pill live" title="Estimated tokens for pinned text per request with Codex on. Excludes lookup cues.">
            In context: ~{alwaysInContextTokens.toLocaleString('en-US')} tok
          </span>
        </div>
        <div className="codex-mode-toggle" role="group" aria-label="Codex view mode">
          <button type="button" aria-pressed={viewMode === 'author'} onClick={() => setViewMode('author')}>Author edit</button>
          <button type="button" aria-pressed={viewMode === 'player'} onClick={() => setViewMode('player')}>Player view</button>
        </div>
      </div>

      <details className="codex-guide">
        <summary>What can the Codex be used for?</summary>
        <div className="codex-guide-body">
          <ul>
            <li><strong>World lore:</strong> keywords load entries on a mention. For less predictable events, add a “Call when” cue. With Narrator Tools, only the title, slug, flags and cue travel until lookup.</li>
            <li><strong>Living records:</strong> combine <strong>Pinned</strong> and <strong>LIVE</strong> for an editable quest log or journal that stays in context.</li>
            <li><strong><code>{'{{user}}'}</code> support:</strong> use <code>{'{{user}}'}</code> in the title, content or cue for the protagonist&apos;s name.</li>
            <li><strong>Negative keywords:</strong> exclude false matches (e.g. keyword <em>bank</em> with negative keyword <em>river, shore</em>).</li>
            <li><strong>Locked-row hints:</strong> <em>Unlockable</em> and <em>Hidden</em> entries can show a one-line riddle or rumor to players without revealing the secret (never sent to the AI).</li>
          </ul>
          <table className="codex-flag-table">
            <tbody>
              <tr><td>Pinned / LIVE</td><td>Pin to include every turn. LIVE lets Narrator Tools edit a pinned record or a record read on demand.</td></tr>
              <tr><td>Auto-expand</td><td>Marks letters, prophecies, clues or trackers intended to surface as a dramatic reveal when triggered.</td></tr>
              <tr><td>Read once</td><td>Stops triggering after the first keyword match or lookup in a completed turn.</td></tr>
              <tr><td>Unlockable</td><td>Appears as <code>???</code> in Player view until a keyword or lookup reveals it, or you unlock it manually.</td></tr>
              <tr><td>Hidden (AI only)</td><td>Secret twists, scripted rules and GM notes: players see only the title and optional teaser hint, never the content.</td></tr>
              <tr><td>Spoiler</td><td>Keeps content behind a tap-to-reveal shield inside Player view.</td></tr>
            </tbody>
          </table>
          <div className="codex-tip-box">
            Tip: keep the trigger note private. Put the cue the narrator should see in “Call when”.
          </div>
        </div>
      </details>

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

      {presentCategories.length > 1 && (
        <div className="codex-cat-tabs" role="tablist" aria-label="Filter codex by category">
          {tabIds.map((cat) => {
            const count = cat === 'all' ? totalEntries : story.codex.filter((e) => e.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={catFilter === cat}
                tabIndex={catFilter === cat ? 0 : -1}
                onClick={() => setCatFilter(cat)}
                onKeyDown={(e) => handleTablistKeyDown(e, tabIds, catFilter, setCatFilter)}
              >
                {cat === 'all' ? `All (${count})` : `${cat} (${count})`}
              </button>
            );
          })}
        </div>
      )}

      <div className="row tight">
        <input type="search" aria-label="Search the codex" placeholder="Search titles, keywords and text" value={q} onChange={(e) => setQ(e.target.value)} />
        <button
          type="button"
          className="ghost small-btn"
          disabled={story.codex.length >= 300}
          onClick={() => {
            const id = newId('x');
            const category: CodexCategory = catFilter === 'all' ? 'lore' : catFilter;
            update((s) => ({
              ...s,
              codex: [...s.codex, { id, slug: uniqueSlug(s.codex, 'New entry'), title: 'New entry', description: '', content: '', category, writable: false, origin: 'author', pinned: false, revealed: true }],
            }));
            setViewMode('author');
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
          {g.items.map((e) => {
            const tokens = entryTokens(e);
            const isLocked = e.unlockable === true && !e.revealed;
            const isPlayerView = viewMode === 'player';
            const displayTitle = isPlayerView && isLocked ? '???' : resolveCodexUser(e.title || 'Untitled', protagName);
            const isLive = (e.pinned || !!e.callWhen) && e.writable;
            const spoilerOpen = !!revealedSpoilers[e.id];

            return (
              <details key={e.id} className="codex-entry" open={open === e.id} onToggle={(ev) => (ev.currentTarget.open ? setOpen(e.id) : open === e.id && setOpen(null))}>
                <summary>
                  <div className="codex-entry-head">
                    <span className="codex-title">{isLocked && isPlayerView ? '🔒 ???' : displayTitle}</span>
                    <span className="codex-badges">
                      <span className="codex-badge tok">{tokens} tok</span>
                      {isLive ? <span className="codex-badge live">LIVE</span> : e.pinned ? <span className="codex-badge">pinned</span> : e.keywords?.length ? <span className="codex-badge">keywords</span> : null}
                      {!isPlayerView && !e.pinned && e.callWhen && <span className="codex-badge">on demand</span>}
                      {e.readOnce && <span className="codex-badge">{e.consumed ? 'used' : 'once'}</span>}
                      {isLocked && <span className="codex-badge hidden-flag">locked</span>}
                      {e.hiddenFromPlayer && <span className="codex-badge hidden-flag">hidden</span>}
                      {e.spoiler && <span className="codex-badge spoiler-flag">spoiler</span>}
                    </span>
                  </div>
                  <span className="desc">
                    {isPlayerView && (isLocked || e.hiddenFromPlayer)
                      ? (e.lockedHint || (isLocked ? 'Undiscovered entry.' : 'AI-only note.'))
                      : e.description}
                  </span>
                </summary>

                {isPlayerView ? (
                  <div className="codex-player-body">
                    {isLocked ? (
                      <div className="stack tight">
                        <p className="hint">{e.lockedHint || 'This entry unlocks automatically when discovered in the story.'}</p>
                        <div>
                          <button type="button" className="ghost small-btn" onClick={() => set(e.id, { revealed: true })}>Reveal manually</button>
                        </div>
                      </div>
                    ) : e.hiddenFromPlayer ? (
                      <p className="hint">{e.lockedHint || 'Hidden AI-only entry. Switch to Author edit to inspect or modify.'}</p>
                    ) : e.spoiler && !spoilerOpen ? (
                      <div className="codex-spoiler-box">
                        <span>This entry is marked as a spoiler.</span>
                        <button type="button" className="ghost small-btn" onClick={() => setRevealedSpoilers((cur) => ({ ...cur, [e.id]: true }))}>Reveal spoiler</button>
                      </div>
                    ) : (
                      <p className="codex-player-text">{resolveCodexUser(e.content || '(Empty entry)', protagName)}</p>
                    )}
                    <div className="row tight">
                      <button type="button" className="ghost small-btn" onClick={() => setViewMode('author')}>Edit entry</button>
                    </div>
                  </div>
                ) : (
                  <div className="stack">
                    <div className="row">
                      <Field label="Title"><input value={e.title} maxLength={160} onChange={(ev) => set(e.id, { title: ev.target.value })} /></Field>
                      <Field label="Category">
                        <select value={e.category} onChange={(ev) => set(e.id, { category: ev.target.value as CodexCategory })}>
                          {CODEX_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </Field>
                    </div>
                    <Field label="Slug" hint="Short unique id for this entry.">
                      <input className="mono" value={e.slug} maxLength={60} onChange={(ev) => set(e.id, { slug: ev.target.value.toLowerCase().replace(/[^\w-]/g, '-') })} />
                    </Field>
                    <Field label="Trigger note / description" hint="Reminds you when this entry matters. Not sent to the narrator.">
                      <input value={e.description} maxLength={240} placeholder="e.g. Read when tracking factions or approaching the northern ruins" onChange={(ev) => set(e.id, { description: ev.target.value })} />
                    </Field>
                    <Field label={`Content (~${tokens} tokens)`} hint="Supports {{user}} placeholder for the protagonist's name.">
                      <textarea rows={6} value={e.content} onChange={(ev) => set(e.id, { content: ev.target.value })} />
                    </Field>
                    <div className="row tight">
                      <button
                        type="button"
                        className="ghost small-btn"
                        onClick={() => set(e.id, { content: `${e.content}${e.content && !e.content.endsWith(' ') ? ' ' : ''}{{user}}` })}
                      >
                        + {'{{user}}'}
                      </button>
                    </div>
                    {!e.pinned && (
                      <>
                        <Field label="Call when" hint={story.packs?.narratorTools && story.packs.codex !== false
                          ? 'Show this cue, title and slug to the narrator. It can fetch the entry before writing, even without a keyword.'
                          : 'Enable Narrator Tools and Codex in Packs to let the narrator look up this entry.'}>
                          <input value={e.callWhen ?? ''} maxLength={240} placeholder="A witness breaks the guild oath" onChange={ev => set(e.id, { callWhen: ev.target.value })} />
                        </Field>
                        <KeysField
                          label="Trigger words"
                          hint={`Comma-separated, up to ${MAX_KEYS}. Whole words, accent-insensitive.`}
                          placeholder="e.g. Marrow Quay, Lantern Guild, lighthouse"
                          keys={e.keywords ?? []}
                          onChange={(keywords) => set(e.id, { keywords })}
                        />
                        <KeysField
                          label="Negative keywords (optional)"
                          hint="If any of these appears in the same scan, the entry is suppressed."
                          placeholder="e.g. river bank, bench, toy"
                          keys={e.negativeKeywords ?? []}
                          onChange={(negativeKeywords) => set(e.id, { negativeKeywords })}
                        />
                      </>
                    )}
                    <div className="codex-flags-grid">
                      <div className="codex-flag-check">
                        <label><input type="checkbox" checked={e.pinned} onChange={(ev) => set(e.id, { pinned: ev.target.checked })} /> Pinned / In context</label>
                        <span>Always sent in full on every turn.</span>
                      </div>
                      <div className="codex-flag-check">
                        <label><input type="checkbox" checked={e.writable} onChange={(ev) => set(e.id, { writable: ev.target.checked })} /> LIVE / Living record</label>
                        <span>Allow Narrator Tools to edit the content. Pin it or add a “Call when” cue.</span>
                      </div>
                      <div className="codex-flag-check">
                        <label><input type="checkbox" checked={e.autoExpand === true} onChange={(ev) => set(e.id, { autoExpand: ev.target.checked })} /> Auto-expand on trigger</label>
                        <span>Flags dramatic reveals (letters, clues).</span>
                      </div>
                      <div className="codex-flag-check">
                        <label>
                          <input
                            type="checkbox"
                            checked={e.readOnce === true}
                            onChange={(ev) => set(e.id, { readOnce: ev.target.checked, ...(ev.target.checked ? {} : { consumed: false }) })}
                          />{' '}
                          Read once (one-shot)
                        </label>
                        <span>{e.consumed ? 'Already consumed in this story.' : 'Triggers only once per story.'}</span>
                      </div>
                      <div className="codex-flag-check">
                        <label>
                          <input
                            type="checkbox"
                            checked={e.unlockable === true}
                            onChange={(ev) => set(e.id, { unlockable: ev.target.checked, revealed: ev.target.checked ? false : true })}
                          />{' '}
                          Unlockable (???)
                        </label>
                        <span>Hidden as ??? until discovered.</span>
                      </div>
                      <div className="codex-flag-check">
                        <label><input type="checkbox" checked={e.hiddenFromPlayer === true} onChange={(ev) => set(e.id, { hiddenFromPlayer: ev.target.checked })} /> Hidden (AI only)</label>
                        <span>GM secrets &amp; twists hidden in Player view.</span>
                      </div>
                      <div className="codex-flag-check">
                        <label><input type="checkbox" checked={e.spoiler === true} onChange={(ev) => set(e.id, { spoiler: ev.target.checked })} /> Spoiler warning</label>
                        <span>Tap-to-reveal shield in Player view.</span>
                      </div>
                    </div>
                    {(e.unlockable || e.hiddenFromPlayer) && (
                      <Field label="Locked-row teaser hint (optional)" hint="One-line riddle or rumor visible to players before discovery. Never sent to the AI.">
                        <input
                          maxLength={240}
                          placeholder="e.g. Rumors speak of a sealed vault beneath the lantern house…"
                          value={e.lockedHint ?? ''}
                          onChange={(ev) => set(e.id, { lockedHint: ev.target.value })}
                        />
                      </Field>
                    )}
                    <div className="row tight wrap">
                      {e.readOnce && e.consumed && (
                        <button type="button" className="ghost small-btn" onClick={() => set(e.id, { consumed: false })}>Reset one-shot</button>
                      )}
                      {e.unlockable && !e.revealed && (
                        <button type="button" className="ghost small-btn" onClick={() => set(e.id, { revealed: true })}>Mark discovered</button>
                      )}
                      <button type="button" className="ghost danger small-btn" onClick={() => update((s) => ({ ...s, codex: s.codex.filter((x) => x.id !== e.id) }))}>Delete entry</button>
                    </div>
                  </div>
                )}
              </details>
            );
          })}
        </section>
      ))}
    </div>
  );
}

/** Comma-separated trigger words. The typed text stays as is while editing; the cleaned list is saved. */
function KeysField({
  label,
  hint,
  placeholder,
  keys,
  onChange,
}: {
  label: string;
  hint: string;
  placeholder: string;
  keys: string[];
  onChange: (keys: string[]) => void;
}) {
  const joined = keys.join(', ');
  const [draft, setDraft] = useState(joined);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(joined);
  }, [joined]);
  return (
    <Field label={label} hint={hint}>
      <input
        value={draft}
        placeholder={placeholder}
        onFocus={() => { focused.current = true; }}
        onChange={(ev) => { setDraft(ev.target.value); onChange(cleanKeys(ev.target.value)); }}
        onBlur={() => { focused.current = false; setDraft(cleanKeys(draft).join(', ')); }}
      />
    </Field>
  );
}
