import { Fragment } from 'react';
import type { DynamicCastSettings, ExpansionPackId, LocalRule, Story } from '../core/types.ts';
import { ContextPackSettings, setOpt, type ContextPackSettingsProps } from './ContextControls.tsx';
import {
  EXPANSION_PACKS,
  PACK_PRESETS,
  applyPackPreset,
  type estimateStoryPackImpacts,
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
  impacts: ReturnType<typeof estimateStoryPackImpacts>;
  endpoint?: string;
  onUpdate: (f: (s: Story) => Story) => void;
}

interface DraftModeProps {
  mode: 'draft';
  packs: Record<ExpansionPackId, boolean>;
  onChange: (next: Record<ExpansionPackId, boolean>) => void;
  dynamicCast?: DynamicCastSettings;
  narratorGuide?: boolean;
  localRules?: LocalRule[];
  onDynamicCast?: (next: DynamicCastSettings) => void;
  onNarratorGuide?: (next: boolean) => void;
  onLocalRules?: (next: LocalRule[] | undefined) => void;
}

export type ExpansionPacksPanelProps = StoryModeProps | DraftModeProps;

export function ExpansionPacksPanel(props: ExpansionPacksPanelProps) {
  const isStory = props.mode === 'story';
  const resolved = isStory ? resolveStoryPacks(props.story) : props.packs;
  const impacts = isStory ? props.impacts : null;
  const impactById = new Map(impacts?.items.map((i) => [i.id, i]) ?? []);
  const activeCount = Object.values(resolved).filter(Boolean).length;

  const contextSettings: ContextPackSettingsProps | null = props.mode === 'story'
    ? {
        notesOn: resolved.notes,
        dynamicCast: props.story.dynamicCast,
        onDynamicCast: (next) => props.onUpdate((s) => ({ ...s, dynamicCast: next })),
        narratorGuide: props.story.narratorGuide ?? resolved.dynamicCast,
        onNarratorGuide: (next) => props.onUpdate((s) => ({ ...s, narratorGuide: next })),
        localRules: props.story.localRules,
        onLocalRules: (next) => props.onUpdate((s) => setOpt(s, 'localRules', next)),
      }
    : props.onDynamicCast && props.onNarratorGuide && props.onLocalRules
      ? {
          notesOn: resolved.notes,
          dynamicCast: props.dynamicCast,
          onDynamicCast: props.onDynamicCast,
          narratorGuide: props.narratorGuide ?? true,
          onNarratorGuide: props.onNarratorGuide,
          localRules: props.localRules,
          onLocalRules: props.onLocalRules,
        }
      : null;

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
            Choose what this story uses. Turning a pack off keeps your saved data.
          </p>
        </div>
        <div className="packs-summary-metrics">
          <span className="packs-pill accent">{activeCount}/{EXPANSION_PACKS.length} active</span>
          {impacts && (
            <span className="packs-pill" title="Estimated narration prompt tokens added by active packs">
              ~{impacts.totalTokens.toLocaleString('en-US')} tok/turn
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
            <li><strong>Dynamic Cast:</strong> Turning it off restores ordinary base profiles, which can increase context. Extra fields stay saved. Hidden fields and dormant characters remain restricted.</li>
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

      {contextSettings && <ContextPackSettings {...contextSettings} section="guide" />}
      <div className="packs-list">
        {EXPANSION_PACKS.map((pack) => {
          const enabled = resolved[pack.id];
          const impact = impactById.get(pack.id);
          return (
            <Fragment key={pack.id}>
              <div className={`pack-card${enabled ? ' is-on' : ''}`} data-pack-id={pack.id}>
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
                        <span className="pack-badge">{enabled ? `~${impact.promptTokens.toLocaleString('en-US')} tok` : '0 tok (off)'}</span>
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
              {contextSettings && enabled && (pack.id === 'dynamicCast' || pack.id === 'functions') && (
                <ContextPackSettings {...contextSettings} section={pack.id} />
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
