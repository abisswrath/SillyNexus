import { useMemo, useState } from 'react';
import {
  CATEGORY_META,
  CHANGELOG_RELEASES,
  filterChangelog,
  type ChangelogCategory,
} from '../core/changelog.ts';
import './ChangelogPage.css';

interface Props {
  appVersion: string | null;
  onOpenSettings?: () => void;
}

const CATEGORIES: Array<{ id: ChangelogCategory | 'all'; label: string }> = [
  { id: 'all', label: 'All changes' },
  { id: 'feature', label: 'Features' },
  { id: 'improvement', label: 'Improvements' },
  { id: 'security', label: 'Security' },
  { id: 'fix', label: 'Fixes' },
  { id: 'setup', label: 'Setup & Tooling' },
];

export function ChangelogPage({ appVersion, onOpenSettings }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ChangelogCategory | 'all'>('all');

  const filtered = useMemo(
    () => filterChangelog(CHANGELOG_RELEASES, query, category),
    [query, category],
  );

  const totalItems = useMemo(
    () => filtered.reduce((acc, r) => acc + r.items.length, 0),
    [filtered],
  );

  const jumpTo = (version: string) => {
    const el = document.getElementById(`release-v${version}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="cl-page" data-testid="changelog-page">
      <header className="cl-hero">
        <div className="cl-hero-main">
          <div className="cl-eyebrow">
            <span>Release history</span>
            {appVersion && <span className="cl-version-pill">Installed v{appVersion}</span>}
          </div>
          <h2>Changelog &amp; What’s New</h2>
          <p className="hint">
            Detailed record of every SillyNexus release — major capabilities, prompt &amp; mechanics refinements, security hardening, and bug fixes.
          </p>
        </div>
        {onOpenSettings && (
          <div className="cl-hero-actions">
            <button type="button" className="ghost" onClick={onOpenSettings}>
              Check for updates in Settings →
            </button>
          </div>
        )}
      </header>

      <div className="cl-controls">
        <div className="cl-search-row">
          <input
            type="search"
            className="cl-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search versions, features, security fixes, MCP, Vault, prompts…"
            aria-label="Filter changelog"
          />
          <span className="cl-count" aria-live="polite">
            {filtered.length} release{filtered.length === 1 ? '' : 's'} · {totalItems} entr{totalItems === 1 ? 'y' : 'ies'}
          </span>
        </div>

        <div className="cl-filter-row" role="group" aria-label="Filter by change category">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`cl-chip${category === cat.id ? ' on' : ''}`}
              aria-pressed={category === cat.id}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {filtered.length > 0 && (
          <nav className="cl-jump-bar" aria-label="Jump to version">
            <span className="hint">Versions:</span>
            {filtered.map((rel) => (
              <button
                key={rel.version}
                type="button"
                className={`cl-jump-pill${rel.status === 'current' ? ' current' : ''}`}
                onClick={() => jumpTo(rel.version)}
              >
                v{rel.version}
              </button>
            ))}
          </nav>
        )}
      </div>

      {filtered.length === 0 ? (
        <section className="cl-empty card">
          <h3>No matching changelog entries</h3>
          <p className="hint">Try clearing your search query or switching back to “All changes”.</p>
          <div>
            <button type="button" className="ghost" onClick={() => { setQuery(''); setCategory('all'); }}>
              Reset filters
            </button>
          </div>
        </section>
      ) : (
        <ol className="cl-timeline">
          {filtered.map((rel) => (
            <li key={rel.version} id={`release-v${rel.version}`} className="cl-release">
              <div className="cl-rail" aria-hidden="true">
                <span className={`cl-dot${rel.status === 'current' ? ' current' : ''}`} />
                <span className="cl-line" />
              </div>

              <article className="cl-card">
                <div className="cl-card-head">
                  <div className="cl-version-group">
                    <span className={`cl-ver-badge${rel.status === 'current' ? ' current' : ''}`}>
                      v{rel.version}
                    </span>
                    {rel.status === 'current' && <span className="cl-latest-tag">Latest</span>}
                    {appVersion === rel.version && <span className="cl-installed-tag">Running</span>}
                  </div>
                  <h3>{rel.headline}</h3>
                  <p className="cl-summary">{rel.summary}</p>
                </div>

                {!query && category === 'all' && rel.highlights.length > 0 && (
                  <div className="cl-highlights">
                    <span className="cl-highlights-label">Key highlights</span>
                    <ul>
                      {rel.highlights.map((h) => (
                        <li key={h}>{h}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <ul className="cl-items">
                  {rel.items.map((item) => {
                    const meta = CATEGORY_META[item.category];
                    return (
                      <li key={item.title} className="cl-item">
                        <div className="cl-item-head">
                          <span className={`cl-cat-badge tone-${meta.tone}`}>{meta.label}</span>
                          <strong>{item.title}</strong>
                          {item.tags && item.tags.length > 0 && (
                            <span className="cl-tags">
                              {item.tags.map((t) => (
                                <span key={t} className="cl-tag">{t}</span>
                              ))}
                            </span>
                          )}
                        </div>
                        <p className="cl-item-detail">{item.detail}</p>
                      </li>
                    );
                  })}
                </ul>
              </article>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
