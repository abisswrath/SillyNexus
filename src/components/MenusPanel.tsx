import { useState } from 'react';
import type { Story } from '../core/types.ts';
import {
  BUILTIN_MENUS,
  CUSTOM_MENU_COLORS,
  CUSTOM_MENU_ICONS,
  MAX_CUSTOM_TEMPLATES,
  MAX_TEMPLATE_USE_CHARS,
  validateCustomTemplateName,
  type BuiltinMenuId,
  type CustomMenuTemplate,
  type MenuColorId,
  type MenuSettings,
} from '../core/menus.ts';
import type { MenuIconId } from '../core/lines.ts';
import { estimateTokens, menusSection } from '../core/prompts.ts';
import { Field } from './common.tsx';
import { MenuCard } from './MenuCard.tsx';
import { GameIcon } from './MenuIcons.tsx';

const COLOR_IDS = Object.keys(CUSTOM_MENU_COLORS) as MenuColorId[];

export function MenusSettingsSection({ story, onChange, onToggle }: {
  story: Story;
  onChange: (menus: MenuSettings) => void;
  onToggle: (enabled: boolean) => void;
}) {
  const cfg: MenuSettings = story.play?.menus ?? { enabled: false };
  const [openTemplates, setOpenTemplates] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftUse, setDraftUse] = useState('');
  const [draftBase, setDraftBase] = useState<BuiltinMenuId>('generic');
  const [draftIcon, setDraftIcon] = useState<MenuIconId>('star');
  const [draftColor, setDraftColor] = useState<MenuColorId>('violet');
  const [nameErr, setNameErr] = useState<string | null>(null);

  const offSet = new Set<BuiltinMenuId>((cfg.off ?? []).filter((id) => id !== 'generic'));
  const custom = cfg.custom ?? [];
  const enabledCount = BUILTIN_MENUS.length - offSet.size + custom.length;
  const previewStory: Story = { ...story, play: { ...(story.play!), menus: { ...cfg, enabled: true } } };
  const estTokens = estimateTokens(menusSection(previewStory));

  const patch = (next: Partial<MenuSettings>) => onChange({ ...cfg, ...next });

  const toggleBuiltin = (id: BuiltinMenuId, on: boolean) => {
    if (id === 'generic') return;
    const nextOff = on ? (cfg.off ?? []).filter((x) => x !== id) : [...new Set([...(cfg.off ?? []), id])];
    patch({ off: nextOff.length ? nextOff : undefined });
  };

  const setUse = (id: BuiltinMenuId, value: string) => {
    const clean = value.slice(0, MAX_TEMPLATE_USE_CHARS);
    const nextUses = { ...(cfg.uses ?? {}) };
    const def = BUILTIN_MENUS.find((b) => b.id === id)?.defaultUse;
    if (!clean.trim() || clean.trim() === def) delete nextUses[id];
    else nextUses[id] = clean;
    patch({ uses: Object.keys(nextUses).length ? nextUses : undefined });
  };

  const saveCustom = () => {
    const err = validateCustomTemplateName(draftName, custom);
    if (err) { setNameErr(err); return; }
    const use = draftUse.trim().slice(0, MAX_TEMPLATE_USE_CHARS);
    if (!use) { setNameErr('Describe what this template is used for.'); return; }
    const item: CustomMenuTemplate = {
      name: draftName.trim().toLowerCase(),
      use,
      base: draftBase,
      icon: draftIcon,
      color: draftColor,
    };
    patch({ custom: [...custom, item] });
    setDraftName('');
    setDraftUse('');
    setNameErr(null);
    setAdding(false);
  };

  const removeCustom = (name: string) => {
    const next = custom.filter((c) => c.name !== name);
    patch({ custom: next.length ? next : undefined });
  };

  return (
    <details className="settings-section" data-testid="menus-settings">
      <summary>
        <span>Menus</span>
        <span className="section-detail">{cfg.enabled ? `On · ${enabledCount} templates` : 'Off'}</span>
      </summary>
      <div className="settings-section-body stack">
        <div className="preference">
          <label className="switch">
            <span>Game-style menus</span>
            <input type="checkbox" role="switch" checked={cfg.enabled} onChange={(e) => onToggle(e.target.checked)} />
          </label>
          <p className="hint">
            The narrator can show blows, items, shops, letters and other facts as styled cards. Adds about {estTokens} tokens to the cached instructions.
          </p>
        </div>
        {cfg.enabled && (
          <>
            <div className="row tight wrap">
              <button type="button" className="ghost" onClick={() => setOpenTemplates((v) => !v)}>
                {openTemplates ? 'Hide templates' : 'Templates…'}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={!cfg.off?.length && !cfg.uses && !custom.length}
                onClick={() => onChange({ enabled: true })}
              >
                Reset to defaults
              </button>
            </div>
            <p className="hint">This changes the cached instructions once.</p>
            {openTemplates && (
              <div className="stack">
                {BUILTIN_MENUS.map((spec) => {
                  const isOn = spec.id === 'generic' || !offSet.has(spec.id);
                  const useText = cfg.uses?.[spec.id] ?? spec.defaultUse;
                  const customized = cfg.uses?.[spec.id] !== undefined;
                  const openPrev = previewId === spec.id;
                  return (
                    <div key={spec.id} className="card stack tight">
                      <div className="row tight" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                        <span className="row tight" style={{ alignItems: 'center' }}>
                          <GameIcon name={spec.icon} style={{ width: 16, height: 16, color: spec.color }} />
                          <strong>{spec.id}</strong>
                        </span>
                        <span className="row tight" style={{ alignItems: 'center' }}>
                          <button type="button" className="ghost small-btn" onClick={() => setPreviewId(openPrev ? null : spec.id)}>
                            {openPrev ? 'Hide preview' : 'Preview'}
                          </button>
                          <label className="switch" style={{ margin: 0 }}>
                            <span className="sr">{`Enable ${spec.id}`}</span>
                            <input
                              type="checkbox"
                              role="switch"
                              checked={isOn}
                              disabled={spec.id === 'generic'}
                              onChange={(e) => toggleBuiltin(spec.id, e.target.checked)}
                            />
                          </label>
                        </span>
                      </div>
                      <Field label="Used for">
                        <input
                          value={useText}
                          maxLength={MAX_TEMPLATE_USE_CHARS}
                          onChange={(e) => setUse(spec.id, e.target.value)}
                        />
                      </Field>
                      {customized && (
                        <div>
                          <button type="button" className="ghost small-btn" onClick={() => setUse(spec.id, '')}>
                            Reset wording
                          </button>
                        </div>
                      )}
                      {openPrev && <MenuCard raw={spec.sample} custom={custom} />}
                    </div>
                  );
                })}

                {custom.map((c) => {
                  const openPrev = previewId === `custom:${c.name}`;
                  const sample = `> [${c.name}] ${c.name[0]!.toUpperCase()}${c.name.slice(1)}\n> Detail: sample value\n> A custom menu card.`;
                  return (
                    <div key={c.name} className="card stack tight">
                      <div className="row tight" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                        <span className="row tight" style={{ alignItems: 'center' }}>
                          <GameIcon name={c.icon} style={{ width: 16, height: 16, color: CUSTOM_MENU_COLORS[c.color] }} />
                          <strong>{c.name}</strong>
                          <span className="tag">custom · {c.base}</span>
                        </span>
                        <span className="row tight">
                          <button type="button" className="ghost small-btn" onClick={() => setPreviewId(openPrev ? null : `custom:${c.name}`)}>
                            {openPrev ? 'Hide preview' : 'Preview'}
                          </button>
                          <button type="button" className="ghost danger small-btn" onClick={() => removeCustom(c.name)}>
                            Remove
                          </button>
                        </span>
                      </div>
                      <p className="hint">{c.use}</p>
                      {openPrev && <MenuCard raw={sample} custom={custom} />}
                    </div>
                  );
                })}

                {!adding ? (
                  <div>
                    <button
                      type="button"
                      className="ghost"
                      disabled={custom.length >= MAX_CUSTOM_TEMPLATES}
                      onClick={() => { setAdding(true); setNameErr(null); }}
                    >
                      Add a template ({custom.length}/{MAX_CUSTOM_TEMPLATES})
                    </button>
                  </div>
                ) : (
                  <div className="card stack">
                    <h4>New custom template</h4>
                    <Field label="Name" hint="One word, 2–20 chars: a–z, 0–9 or hyphens.">
                      <input
                        value={draftName}
                        maxLength={20}
                        placeholder="prophecy"
                        onChange={(e) => { setDraftName(e.target.value); setNameErr(null); }}
                      />
                    </Field>
                    <Field label="Used for" hint="What the narrator reads (up to 120 chars).">
                      <input
                        value={draftUse}
                        maxLength={MAX_TEMPLATE_USE_CHARS}
                        placeholder="a vision or omen of what may come"
                        onChange={(e) => { setDraftUse(e.target.value); setNameErr(null); }}
                      />
                    </Field>
                    <div className="row">
                      <Field label="Looks like">
                        <select value={draftBase} onChange={(e) => setDraftBase(e.target.value as BuiltinMenuId)}>
                          {BUILTIN_MENUS.map((b) => <option key={b.id} value={b.id}>{b.label} ({b.id})</option>)}
                        </select>
                      </Field>
                      <Field label="Icon">
                        <select value={draftIcon} onChange={(e) => setDraftIcon(e.target.value as MenuIconId)}>
                          {CUSTOM_MENU_ICONS.map((ic) => <option key={ic} value={ic}>{ic}</option>)}
                        </select>
                      </Field>
                      <Field label="Color">
                        <select value={draftColor} onChange={(e) => setDraftColor(e.target.value as MenuColorId)}>
                          {COLOR_IDS.map((cid) => <option key={cid} value={cid}>{cid}</option>)}
                        </select>
                      </Field>
                    </div>
                    {nameErr && <p className="warn" role="alert">{nameErr}</p>}
                    <div className="row tight">
                      <button type="button" onClick={saveCustom}>Save template</button>
                      <button type="button" className="ghost" onClick={() => { setAdding(false); setNameErr(null); }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}
