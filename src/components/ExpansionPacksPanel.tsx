import type { ExpansionPackId, Story } from '../core/types.ts';
import {
  EXPANSION_PACKS,
  PACK_PRESETS,
  applyPackPreset,
  estimateStoryPackImpacts,
  resolveStoryPacks,
  toggleStoryPack,
  type PackCategory,
  type PackPresetId,
} from '../core/packs.ts';
import './ExpansionPacksPanel.css';

const CATEGORY_LABELS: Record<PackCategory, string> = {
  continuity: 'Continuity',
  rpg: 'RPG & Systems',
  visual: 'Visuals',
  writing: 'Writing',
};

interface StoryModeProps {
  mode: 'story';
  story: Story;
  endpoint?: string;
  onUpdate: (f: (s: Story) => Story) => void;
}

interface DraftModeProps {
  mode: 'draft';
  packs: Record<ExpansionPackId, boolean>;
  onChange: (next: Record<ExpansionPackId, boolean>) => void;
}

export type ExpansionPacksPanelProps = StoryModeProps | DraftModeProps;

export function ExpansionPacksPanel(props: ExpansionPacksPanelProps) {
  const isStory = props.mode === 'story';
  const resolved = isStory ? resolveStoryPacks(props.story) : props.packs;
  const impacts = isStory ? estimateStoryPackImpacts(props.story) : null;
  const impactById = new Map(impacts?.items.map((i) => [i.id, i]) ?? []);
  const activeCount = Object.values(resolved).filter(Boolean).length;

  const handleToggle = (id: ExpansionPackId, enabled: boolean) => {
    if (isStory) {
      props.onUpdate((s) => toggleStoryPack(s, id, enabled, props.endpoint));
    } else {
      props.onChange({ ...props.packs, [id]: enabled });
    }
  };

  const handlePreset = (presetId: PackPresetId) => {
    const preset = PACK_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    if (isStory) {
      props.onUpdate((s) => applyPackPreset(s, presetId, props.endpoint));
    } else {
      props.onChange({ ...preset.packs });
    }
  };

  return (
    <div className="packs-panel stack" data-testid="expansion-packs-panel">
      <div className="packs-summary-bar">
        <div>
          <strong>Expansion Packs</strong>
          <p className="hint">
            Turn features on or off per story. Disabled packs add 0 tokens and 0 extra calls while keeping your saved data intact.
          </p>
        </div>
        <div className="packs-summary-metrics">
          <span className="packs-pill accent">{activeCount}/{EXPANSION_PACKS.length} active</span>
          {impacts && (
            <span className="packs-pill" title="Estimated narration prompt tokens added by active packs">
              ~{impacts.totalTokens.toLocaleString()} tok/turn
            </span>
          )}
        </div>
      </div>

      <details className="packs-guide">
        <summary>How Expansion Packs work</summary>
        <div className="packs-guide-body">
          <ul>
            <li><strong>Per-story toggles:</strong> Each story activates only the systems it needs — a pure drama pays 0 tokens for RPG sheets or menus, while an Isekai RPG can combine all of them.</li>
            <li><strong>Zero data loss:</strong> Turning a pack off keeps your chapters, codex entries, sheets, gallery and rules stored safely. Turn it back on anytime and everything returns.</li>
            <li><strong>Transparent cost:</strong> Badges on each card show whether a pack is local-only (<code>0 extra calls</code>) or schedules auxiliary model calls (such as chapter summaries, Sheet AI, or the visual picker).</li>
            <li><strong>One-click presets:</strong> Pick a preset below as a starting point, then fine-tune any individual toggle underneath.</li>
          </ul>
        </div>
      </details>

      <div className="packs-presets" role="group" aria-label="Story expansion presets">
        <span className="packs-presets-label">Quick presets</span>
        <div className="packs-preset-grid">
          {PACK_PRESETS.map((preset) => {
            const matches = EXPANSION_PACKS.every((p) => resolved[p.id] === preset.packs[p.id]);
            return (
              <button
                key={preset.id}
                type="button"
                className={`packs-preset-btn${matches ? ' active' : ''}`}
                aria-pressed={matches}
                onClick={() => handlePreset(preset.id)}
              >
                <strong>{preset.name}</strong>
                <span>{preset.tagline}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="packs-list">
        {EXPANSION_PACKS.map((pack) => {
          const enabled = resolved[pack.id];
          const impact = impactById.get(pack.id);
          return (
            <div key={pack.id} className={`pack-card${enabled ? ' is-on' : ''}`} data-pack-id={pack.id}>
              <div className="pack-card-main">
                <div className="pack-card-head">
                  <span className="pack-name">{pack.name}</span>
                  <span className={`pack-cat cat-${pack.category}`}>{CATEGORY_LABELS[pack.category]}</span>
                </div>
                <p className="pack-desc">{pack.summary}</p>
                <div className="pack-meta-row">
                  <span className={`pack-badge${pack.hasExtraCalls ? ' warn' : ''}`}>{pack.callsNote}</span>
                  {impact && (
                    <>
                      <span className="pack-badge">{enabled ? `~${impact.promptTokens.toLocaleString()} tok` : '0 tok (off)'}</span>
                      <span className="pack-badge muted">{impact.dataSummary}</span>
                    </>
                  )}
                </div>
              </div>
              <label className="switch pack-toggle">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={`Enable ${pack.name}`}
                  checked={enabled}
                  onChange={(e) => handleToggle(pack.id, e.target.checked)}
                />
              </label>
            </div>
          );
        })}
      </div>
    </div>
  );
}
