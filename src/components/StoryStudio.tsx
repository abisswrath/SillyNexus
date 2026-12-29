import { useEffect, useRef, useState } from 'react';
import type { CodexCategory, PlayStyle, Scenery, SceneTime, Settings, Story } from '../core/types.ts';
import { CODEX_CATEGORIES } from '../core/types.ts';
import { SCENERIES, TIMES } from '../core/scene.ts';
import { DEFAULT_PLAY_STYLE } from '../core/playStyle.ts';
import {
  STUDIO_BLUEPRINTS,
  buildStoryFromStudio,
  draftHasText,
  requestStudioDraft,
  type StudioConcept,
  type StudioDraft,
  type StudioMediaBundle,
} from '../core/storyStudio.ts';
import { requestGenerate, requestGenerateImage } from '../api.ts';
import { validateEndpoint } from '../core/endpoint.ts';
import { fromBase64, sniffImage } from '../core/media.ts';
import { optimizeImage, optimizeUploadsEnabled } from '../core/imageOptimize.ts';
import { fmtUsd } from '../core/spend.ts';
import type { VaultMediaItem } from '../core/vaultEnvelope.ts';
import { Field, handleTablistKeyDown } from './common.tsx';
import { KeysField } from './KeysField.tsx';
import { ModelAnswer } from './ModelAnswer.tsx';
import { StartingSheetField } from './SheetEditor.tsx';
import { PlayStyleEditor } from './PlayStyleEditor.tsx';
import { emptySecret } from './VaultDialog.tsx';
import { initialProtectionMode, ProtectionChoice, protectionReady, type ProtectionMode } from './ProtectionChoice.tsx';
import './StoryStudio.css';

interface StudioAsset {
  id: string;
  label: string;
  character?: string;
  type: string;
  bytes: Uint8Array;
  url: string;
}

export interface StoryStudioProps {
  settings: Settings;
  apiKey: string;
  hasKey: boolean;
  defaultPlayStyle: PlayStyle;
  masterUnlocked: boolean;
  secure?: boolean;
  disabled: boolean;
  onCreate: (story: Story, media: VaultMediaItem[], protection: { mode: ProtectionMode; password?: string; recovery?: boolean }) => Promise<string | null>;
  onClose: () => void;
}

type StudioTab = 'core' | 'cast' | 'codex' | 'openings' | 'art';

function randomHex32(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function fileToAsset(file: Blob, label: string, character?: string): Promise<StudioAsset | string> {
  const opt = await optimizeImage(file, { enabled: optimizeUploadsEnabled() });
  const sniff = sniffImage(opt.bytes);
  if (!sniff.ok) return sniff.reason;
  const blob = new Blob([opt.bytes as BlobPart], { type: sniff.type });
  return {
    id: randomHex32(),
    label: label.slice(0, 80) || 'Image',
    ...(character ? { character } : {}),
    type: sniff.type,
    bytes: opt.bytes,
    url: URL.createObjectURL(blob),
  };
}

export function StoryStudio({
  settings,
  apiKey,
  hasKey,
  defaultPlayStyle,
  masterUnlocked,
  secure = true,
  disabled,
  onCreate,
  onClose,
}: StoryStudioProps) {
  const [step, setStep] = useState<'concept' | 'edit'>('concept');
  const [tab, setTab] = useState<StudioTab>('core');
  const [concept, setConcept] = useState<StudioConcept>({
    idea: '',
    genre: 'Isekai Fantasy',
    tone: 'Expressive anime / light-novel feel',
    language: defaultPlayStyle?.language ?? '',
    openingCount: 2,
    playStyle: defaultPlayStyle ?? DEFAULT_PLAY_STYLE,
    mechanicsPack: 'none',
  });
  const [draft, setDraft] = useState<StudioDraft | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const templateRef = useRef<StudioDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genCost, setGenCost] = useState<string | null>(null);
  const [modelText, setModelText] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const genBusyRef = useRef(false);
  const creatingRef = useRef(false);

  // Artwork staged in memory until story creation
  const [cover, setCover] = useState<StudioAsset | null>(null);
  const [backgrounds, setBackgrounds] = useState<StudioAsset[]>([]);
  const [foregrounds, setForegrounds] = useState<StudioAsset[]>([]);
  const [artError, setArtError] = useState<string | null>(null);
  const [imgModel, setImgModel] = useState('');
  const [imgBusy, setImgBusy] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null);

  // Protection & creation
  const [protectionMode, setProtectionMode] = useState<ProtectionMode>(() => initialProtectionMode(masterUnlocked, settings.encryptByDefault));
  const [secret, setSecret] = useState({ ...emptySecret });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setProtectionMode((prev) => {
      if (masterUnlocked && prev !== 'master') return 'master';
      if (!masterUnlocked && prev === 'master') return settings.encryptByDefault && secure ? 'password' : 'local';
      return prev;
    });
  }, [masterUnlocked, settings.encryptByDefault, secure]);

  const urlsRef = useRef<string[]>([]);
  const mountedRef = useRef(true);
  const imgAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    urlsRef.current = [
      ...(cover ? [cover.url] : []),
      ...backgrounds.map((b) => b.url),
      ...foregrounds.map((f) => f.url),
    ];
  }, [cover, backgrounds, foregrounds]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      imgAbortRef.current?.abort();
      for (const u of urlsRef.current) URL.revokeObjectURL(u);
    };
  }, []);

  /** A template nobody has changed can be loaded again, so it may go without asking. */
  const mayReplaceText = () => !draftRef.current || draftRef.current === templateRef.current || !draftHasText(draftRef.current)
    || window.confirm('This replaces the title, premise, characters, lorebook and openings you have now. Your images stay. Continue?');

  const loadBlueprint = (bp: (typeof STUDIO_BLUEPRINTS)[number]) => {
    if (!mayReplaceText()) return;
    templateRef.current = structuredClone(bp.draft);
    setDraft(templateRef.current);
    setGenError(null);
    setGenCost(null);
    setStep('edit');
    setTab('core');
  };

  const handleClose = () => {
    abortRef.current?.abort();
    imgAbortRef.current?.abort();
    setSecret({ ...emptySecret });
    onClose();
  };

  const generateDraft = async () => {
    if (genBusyRef.current) return;
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) { setGenError(ep.reason); return; }
    if (!hasKey) { setGenError('Connect your AI provider in Settings → Connection first.'); return; }
    if (!mayReplaceText()) return;
    const before = draftRef.current;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    genBusyRef.current = true;
    setGenerating(true);
    setGenError(null);
    setGenCost(null);
    try {
      const answer = await requestStudioDraft(concept, settings, (body) => requestGenerate(ep.url, apiKey, body, ac.signal));
      if (!mountedRef.current || ac.signal.aborted) return;
      if (typeof answer.costUsd === 'number') setGenCost(fmtUsd(answer.costUsd));
      if (!answer.ok) {
        setGenError(answer.message);
        if (answer.text) setModelText(answer.text);
        return;
      }
      // Written after the first question, while the model was working.
      if (draftRef.current !== before && !window.confirm('You changed the storyline while the AI was writing. Replace your text with the new draft?')) {
        setGenError('Your text was kept. The draft from the AI is below.');
        setModelText(JSON.stringify(answer.draft, null, 2));
        return;
      }
      setDraft(answer.draft);
      setModelText('');
      setStep('edit');
      setTab('core');
    } catch (err) {
      if (mountedRef.current && !ac.signal.aborted) setGenError(err instanceof Error ? err.message : 'Draft generation failed.');
    } finally {
      genBusyRef.current = false;
      if (mountedRef.current) setGenerating(false);
    }
  };

  const copyPrompt = async (key: string, text: string) => {
    if (!navigator.clipboard?.writeText) {
      setArtError('Clipboard copying is unavailable here.');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      if (mountedRef.current) setCopiedPrompt(key);
    } catch {
      if (mountedRef.current) setArtError('Could not copy prompt to clipboard.');
    }
  };

  const uploadArt = async (slot: 'cover' | 'bg' | 'fg', file: File | undefined, label?: string) => {
    if (!file) return;
    setArtError(null);
    const cleanName = (label || file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')).trim() || 'Artwork';
    const res = await fileToAsset(file, cleanName);
    if (typeof res === 'string') { if (mountedRef.current) setArtError(res); return; }
    if (!mountedRef.current) { URL.revokeObjectURL(res.url); return; }
    res.id = randomHex32();
    if (slot === 'cover') {
      setCover((prev) => { if (prev) URL.revokeObjectURL(prev.url); return res; });
    } else if (slot === 'bg') {
      setBackgrounds((cur) => [...cur, res]);
    } else {
      setForegrounds((cur) => [...cur, res]);
    }
  };

  const generateArt = async (slot: 'cover' | 'bg' | 'fg', prompt: string, label: string) => {
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) { setArtError(ep.reason); return; }
    if (!imgModel.trim()) { setArtError('Enter an image model ID first (for example flux-schnell or gpt-image-1).'); return; }
    imgAbortRef.current?.abort();
    const ac = new AbortController();
    imgAbortRef.current = ac;
    setArtError(null);
    setImgBusy(prompt);
    try {
      const r = await requestGenerateImage(ep.url, apiKey, imgModel.trim(), prompt, '1024x1536');
      if (!mountedRef.current || ac.signal.aborted) return;
      if (!r.ok) { setArtError(r.message); return; }
      const bytes = fromBase64(r.data);
      if (!bytes) { setArtError('Could not decode generated image.'); return; }
      const blob = new Blob([bytes as BlobPart], { type: r.type });
      const asset = await fileToAsset(blob, label);
      if (typeof asset === 'string') { if (mountedRef.current) setArtError(asset); return; }
      if (!mountedRef.current || ac.signal.aborted) { URL.revokeObjectURL(asset.url); return; }
      asset.id = randomHex32();
      if (slot === 'cover') {
        setCover((prev) => { if (prev) URL.revokeObjectURL(prev.url); return asset; });
      } else if (slot === 'bg') setBackgrounds((cur) => [...cur, asset]);
      else setForegrounds((cur) => [...cur, asset]);
    } catch (err) {
      if (mountedRef.current && !ac.signal.aborted) setArtError(err instanceof Error ? err.message : 'Image generation failed.');
    } finally {
      if (mountedRef.current) setImgBusy(null);
    }
  };

  const submitStory = async () => {
    if (!draft || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const mediaBundle: StudioMediaBundle = {
        ...(cover ? { cover: { id: cover.id, type: cover.type, bytes: cover.bytes } } : {}),
        backgrounds: backgrounds.map((b) => ({ label: b.label, id: b.id, type: b.type, bytes: b.bytes })),
        foregrounds: foregrounds.map((f) => ({ label: f.label, character: f.character, id: f.id, type: f.type, bytes: f.bytes })),
      };
      const cleanedDraft: StudioDraft = {
        ...draft,
        openings: draft.openings.filter((o) => o.narration.trim().length > 0),
      };
      const story = buildStoryFromStudio(cleanedDraft, {
        endpoint: settings.baseUrl,
        mediaPicker: backgrounds.length > 0 || foregrounds.length > 0,
        media: mediaBundle,
      });
      const vaultMedia: VaultMediaItem[] = [
        ...(cover ? [{ id: cover.id, type: cover.type, bytes: cover.bytes }] : []),
        ...backgrounds.map((b) => ({ id: b.id, type: b.type, bytes: b.bytes })),
        ...foregrounds.map((f) => ({ id: f.id, type: f.type, bytes: f.bytes })),
      ];
      const err = await onCreate(story, vaultMedia, {
        mode: protectionMode,
        ...(protectionMode === 'password' ? { password: secret.password, recovery: secret.recovery } : {}),
      });
      if (!mountedRef.current) return;
      if (err) setCreateError(err);
      else setSecret({ ...emptySecret });
    } catch (e) {
      if (mountedRef.current) setCreateError(e instanceof Error ? e.message : 'Could not create the story.');
    } finally {
      creatingRef.current = false;
      if (mountedRef.current) setCreating(false);
    }
  };

  const canCreate = !disabled && !creating && !!draft?.title.trim() && !!draft?.premise.trim()
    && protectionReady(protectionMode, masterUnlocked, secret);

  if (step === 'concept' || !draft) {
    return (
      <div className="studio">
        <div className="studio-hero">
          <h3>Create Storyline</h3>
          <p>
            Build a complete visual-novel or roleplay world in one flow: start from a 0-token starter blueprint or let your connected AI draft the premise, cast, keyword lorebook, multiple openings and art prompts for you to refine.
          </p>
          {draft && <button type="button" className="ghost" onClick={() => setStep('edit')}>Back to your draft ›</button>}
        </div>

        <section className="stack tight">
          <h4>Starter blueprints (0 tokens · ready in 1 click)</h4>
          <div className="studio-blueprints">
            {STUDIO_BLUEPRINTS.map((bp) => (
              <button key={bp.id} type="button" className="studio-bp" onClick={() => loadBlueprint(bp)}>
                <span className="studio-bp-tag">{bp.tag}</span>
                <strong>{bp.label}</strong>
                <p>{bp.summary}</p>
              </button>
            ))}
          </div>
        </section>

        <section className="card stack">
          <h3>AI Story Architect</h3>
          <p className="hint">One single request to your configured model (<code>{settings.model || 'not set'}</code>). Review and edit every word before saving.</p>
          <Field label="Describe your story idea" hint="Setting, protagonist, tone, factions, romance or mystery hooks — a paragraph works great.">
            <textarea
              rows={4}
              value={concept.idea}
              placeholder="e.g. A stranded clockmaker washes ashore in a sunlit island kingdom ruled by rival sky-ship guilds, where memories are traded as currency…"
              onChange={(e) => setConcept((c) => ({ ...c, idea: e.target.value }))}
            />
          </Field>
          <div className="studio-grid-2">
            <Field label="Genre">
              <input value={concept.genre} onChange={(e) => setConcept((c) => ({ ...c, genre: e.target.value }))} />
            </Field>
            <Field label="Tone & atmosphere">
              <input value={concept.tone} onChange={(e) => setConcept((c) => ({ ...c, tone: e.target.value }))} />
            </Field>
          </div>
          <Field label="Selectable openings">
            <select value={concept.openingCount} onChange={(e) => setConcept((c) => ({ ...c, openingCount: Number(e.target.value) as 1 | 2 | 3 }))}>
              <option value={1}>1 opening scene</option>
              <option value={2}>2 opening choices</option>
              <option value={3}>3 opening choices</option>
            </select>
          </Field>
          <PlayStyleEditor
            label="Play style"
            value={concept.playStyle}
            onChange={(playStyle) => setConcept((c) => ({ ...c, playStyle, language: playStyle.language ?? '' }))}
          />
          <label className="switch">
            <span>Enable character sheets for stats, inventory and abilities</span>
            <input type="checkbox" role="switch" checked={concept.sheetsEnabled !== false && (concept.sheetsEnabled === true || concept.mechanicsPack !== 'none')} onChange={(e) => setConcept((c) => ({ ...c, sheetsEnabled: e.target.checked, mechanicsPack: e.target.checked ? 'sheets_only' : 'none' }))} />
          </label>
          <label className="switch">
            <span>Game-style menus</span>
            <input type="checkbox" role="switch" checked={concept.menusEnabled !== false} onChange={(e) => setConcept((c) => ({ ...c, menusEnabled: e.target.checked }))} />
          </label>
          {genError && <p className="warn" role="alert">{genError}</p>}
          {modelText && <ModelAnswer text={modelText} />}
          <div className="row tight wrap">
            {generating ? (
              <button type="button" className="danger" onClick={() => abortRef.current?.abort()}>Stop generation</button>
            ) : (
              <button type="button" disabled={!concept.idea.trim() || !settings.model.trim()} onClick={() => void generateDraft()}>
                ✦ Generate Story Blueprint
              </button>
            )}
            <button type="button" className="ghost" onClick={handleClose}>Cancel</button>
            {genCost && <span className="hint">Draft cost: {genCost}</span>}
          </div>
        </section>
      </div>
    );
  }

  const studioTabs: readonly StudioTab[] = ['core', 'cast', 'codex', 'openings', 'art'];

  return (
    <div className="studio">
      <div className="row tight wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <button type="button" className="ghost small-btn" onClick={() => setStep('concept')}>‹ Back to concept &amp; blueprints</button>
        {genCost && <span className="tag">Draft cost: {genCost}</span>}
      </div>

      <div className="studio-tabs" role="tablist" aria-label="Studio draft sections">
        <button type="button" role="tab" aria-selected={tab === 'core'} tabIndex={tab === 'core' ? 0 : -1} onClick={() => setTab('core')} onKeyDown={(e) => handleTablistKeyDown(e, studioTabs, tab, setTab)}>Core</button>
        <button type="button" role="tab" aria-selected={tab === 'cast'} tabIndex={tab === 'cast' ? 0 : -1} onClick={() => setTab('cast')} onKeyDown={(e) => handleTablistKeyDown(e, studioTabs, tab, setTab)}>Cast ({draft.cast.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'codex'} tabIndex={tab === 'codex' ? 0 : -1} onClick={() => setTab('codex')} onKeyDown={(e) => handleTablistKeyDown(e, studioTabs, tab, setTab)}>Lorebook ({draft.codex.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'openings'} tabIndex={tab === 'openings' ? 0 : -1} onClick={() => setTab('openings')} onKeyDown={(e) => handleTablistKeyDown(e, studioTabs, tab, setTab)}>Openings ({draft.openings.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'art'} tabIndex={tab === 'art' ? 0 : -1} onClick={() => setTab('art')} onKeyDown={(e) => handleTablistKeyDown(e, studioTabs, tab, setTab)}>Art ({(cover ? 1 : 0) + backgrounds.length + foregrounds.length})</button>
      </div>

      {tab === 'core' && (
        <div className="stack">
          <Field label="Title"><input maxLength={200} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
          <Field label="Premise"><textarea rows={5} value={draft.premise} onChange={(e) => setDraft({ ...draft, premise: e.target.value })} /></Field>
          <Field label="Extra style guidance (optional)" hint="Appended to the default Storyteller prompt. Leave blank for the default.">
            <textarea rows={3} value={draft.narratorPrompt} onChange={(e) => setDraft({ ...draft, narratorPrompt: e.target.value })} />
          </Field>
          <div className="studio-grid-2">
            <Field label="Fallback scenery">
              <select value={draft.scenery} onChange={(e) => setDraft({ ...draft, scenery: e.target.value as Scenery })}>
                {SCENERIES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Fallback sky / lighting">
              <select value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value as SceneTime })}>
                {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
          </div>
          <PlayStyleEditor label="Play style" value={draft.playStyle} onChange={(playStyle) => setDraft({ ...draft, playStyle })} />
          <label className="switch">
            <span>Enable character sheets for stats, inventory and abilities</span>
            <input
              type="checkbox"
              role="switch"
              checked={draft.sheetsEnabled !== false && (draft.sheetsEnabled === true || draft.mechanicsPack !== 'none' || draft.cast.some((c) => !!c.sheet?.trim()))}
              onChange={(e) => setDraft({ ...draft, sheetsEnabled: e.target.checked, mechanicsPack: e.target.checked ? 'sheets_only' : 'none', customMechanics: undefined })}
            />
          </label>
          <label className="switch">
            <span>Game-style menus</span>
            <input type="checkbox" role="switch" checked={draft.menusEnabled !== false} onChange={(e) => setDraft({ ...draft, menusEnabled: e.target.checked })} />
          </label>
        </div>
      )}

      {tab === 'cast' && (
        <div className="stack">
          {draft.cast.map((c, i) => (
            <div key={i} className="studio-item">
              <div className="studio-item-head">
                <span className="swatch" style={{ background: `hsl(${c.hue} 75% 60%)` }} aria-hidden="true" />
                <strong>{c.name || 'Unnamed'}</strong>
                {c.isPlayer && <span className="tag you">protagonist</span>}
              </div>
              <div className="studio-grid-2">
                <Field label="Name"><input value={c.name} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)) })} /></Field>
                <Field label="Role"><input value={c.role} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, role: e.target.value } : x)) })} /></Field>
              </div>
              <Field label="Appearance"><textarea rows={2} value={c.appearance} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, appearance: e.target.value } : x)) })} /></Field>
              <Field label="Personality"><textarea rows={2} value={c.personality} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, personality: e.target.value } : x)) })} /></Field>
              <Field label="Notes"><textarea rows={2} value={c.notes} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, notes: e.target.value } : x)) })} /></Field>
              <StartingSheetField text={c.sheet} onChange={sheet => setDraft({ ...draft, cast: draft.cast.map((x, idx) => idx === i ? { ...x, sheet, sheetOptions: sheet ? x.sheetOptions : undefined } : x) })} />
              <div className="row tight wrap">
                <label className="check">
                  <input type="checkbox" checked={c.isPlayer} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => ({ ...x, isPlayer: idx === i ? e.target.checked : e.target.checked ? false : x.isPlayer })) })} />
                  Protagonist
                </label>
                <button type="button" className="ghost small-btn danger-text" onClick={() => setDraft({ ...draft, cast: draft.cast.filter((_, idx) => idx !== i) })}>Remove</button>
              </div>
            </div>
          ))}
          <button
            type="button"
            className="ghost"
            onClick={() => setDraft({
              ...draft,
              cast: [...draft.cast, { name: 'New character', role: '', appearance: '', personality: '', notes: '', isPlayer: false, hue: Math.floor(Math.random() * 360) }],
            })}
          >
            + Add character
          </button>
        </div>
      )}

      {tab === 'codex' && (
        <div className="stack">
          <p className="hint">Pins always stay in context. Keywords load lore on mentions. With Narrator Tools, a “Call when” cue allows on-demand lookup.</p>
          {draft.codex.map((entry, i) => (
            <div key={i} className="studio-item">
              <div className="studio-grid-2">
                <Field label="Title"><input value={entry.title} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, title: e.target.value } : x)) })} /></Field>
                <Field label="Category">
                  <select value={entry.category} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, category: e.target.value as CodexCategory } : x)) })}>
                    {CODEX_CATEGORIES.map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                  </select>
                </Field>
              </div>
              <KeysField
                label="Keywords (comma-separated)"
                placeholder="e.g. lantern, guild, archivist"
                keys={entry.keywords}
                onChange={(keywords) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, keywords } : x)) })}
              />
              <Field label="Call when"><input maxLength={240} value={entry.callWhen ?? ''} onChange={e => setDraft({ ...draft, codex: draft.codex.map((x, idx) => idx === i ? { ...x, callWhen: e.target.value } : x) })} /></Field>
              <Field label="Content"><textarea rows={3} value={entry.content} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, content: e.target.value } : x)) })} /></Field>
              <div className="row tight wrap">
                <label className="check">
                  <input type="checkbox" checked={entry.pinned} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, pinned: e.target.checked } : x)) })} />
                  Pinned (always in context)
                </label>
                <label><input type="checkbox" checked={entry.writable === true} onChange={e => setDraft({ ...draft, codex: draft.codex.map((x, idx) => idx === i ? { ...x, writable: e.target.checked } : x) })} /> LIVE · allow narrator edits</label>
                <button type="button" className="ghost small-btn danger-text" onClick={() => setDraft({ ...draft, codex: draft.codex.filter((_, idx) => idx !== i) })}>Remove</button>
              </div>
            </div>
          ))}
          <button
            type="button"
            className="ghost"
            onClick={() => setDraft({
              ...draft,
              codex: [...draft.codex, { title: 'New entry', category: 'lore', description: '', content: '', pinned: false, keywords: [] }],
            })}
          >
            + Add lorebook entry
          </button>
        </div>
      )}

      {tab === 'openings' && (
        <div className="stack">
          <p className="hint">Selectable starting scenes shown before Turn 1 (0 tokens to start playing).</p>
          {draft.openings.map((o, i) => (
            <div key={i} className="studio-item">
              <Field label={`Opening ${i + 1} title`}>
                <input maxLength={80} value={o.title} onChange={(e) => setDraft({ ...draft, openings: draft.openings.map((x, idx) => (idx === i ? { ...x, title: e.target.value } : x)) })} />
              </Field>
              <Field label="Opening narration">
                <textarea rows={5} value={o.narration} onChange={(e) => setDraft({ ...draft, openings: draft.openings.map((x, idx) => (idx === i ? { ...x, narration: e.target.value } : x)) })} />
              </Field>
              <button type="button" className="ghost small-btn danger-text" style={{ alignSelf: 'flex-start' }} onClick={() => setDraft({ ...draft, openings: draft.openings.filter((_, idx) => idx !== i) })}>Remove opening</button>
            </div>
          ))}
          <button
            type="button"
            className="ghost"
            onClick={() => setDraft({ ...draft, openings: [...draft.openings, { title: `Opening ${draft.openings.length + 1}`, narration: '' }] })}
          >
            + Add opening
          </button>
        </div>
      )}

      {tab === 'art' && (
        <div className="stack">
          <p className="hint">Upload a 2:3 cover, backgrounds, and transparent foreground sprites now — or copy the suggested prompts below to any image generator. You can also generate directly with an OpenAI-compatible image model (manual, on demand only).</p>
          {artError && <p className="warn" role="alert">{artError}</p>}

          <details className="card">
            <summary><strong>Optional: On-demand AI image generation (BYOK)</strong></summary>
            <div className="stack" style={{ marginTop: 10 }}>
              <Field label="Image model ID" hint="Sent to your configured endpoint's /images/generations route only when you click Generate below.">
                <input value={imgModel} placeholder="e.g. flux-schnell, gpt-image-1, hidream" onChange={(e) => setImgModel(e.target.value)} />
              </Field>
            </div>
          </details>

          <div className="studio-art-card">
            <div className="studio-art-preview">
              {cover ? <img src={cover.url} alt="Story cover" /> : <span>2:3 cover</span>}
            </div>
            <div className="stack tight">
              <strong>Story cover</strong>
              {draft.artPrompts.cover && <p className="studio-prompt-text">{draft.artPrompts.cover}</p>}
              <div className="row tight wrap">
                <label className="ghost small-btn" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
                  Upload cover
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => void uploadArt('cover', e.target.files?.[0], draft.title)} />
                </label>
                {draft.artPrompts.cover && (
                  <>
                    <button type="button" className="ghost small-btn" onClick={() => void copyPrompt('cover', draft.artPrompts.cover)}>
                      {copiedPrompt === 'cover' ? 'Copied' : 'Copy prompt'}
                    </button>
                    {imgModel.trim() && (
                      <button type="button" className="ghost small-btn" disabled={!!imgBusy} onClick={() => void generateArt('cover', draft.artPrompts.cover, draft.title)}>
                        {imgBusy === draft.artPrompts.cover ? 'Generating…' : '✦ Generate'}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="stack tight">
            <h4>Backgrounds ({backgrounds.length})</h4>
            {draft.artPrompts.backgrounds.map((prompt, i) => (
              <div key={i} className="studio-item">
                <p className="studio-prompt-text"><strong>Suggested background {i + 1}:</strong> {prompt}</p>
                <div className="row tight wrap">
                  <button type="button" className="ghost small-btn" onClick={() => void copyPrompt(`bg-${i}`, prompt)}>
                    {copiedPrompt === `bg-${i}` ? 'Copied' : 'Copy prompt'}
                  </button>
                  {imgModel.trim() && (
                    <button type="button" className="ghost small-btn" disabled={!!imgBusy} onClick={() => void generateArt('bg', prompt, `Scene ${i + 1}`)}>
                      {imgBusy === prompt ? 'Generating…' : '✦ Generate'}
                    </button>
                  )}
                </div>
              </div>
            ))}
            <label className="ghost small-btn" style={{ alignSelf: 'flex-start', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
              + Upload background image
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => void uploadArt('bg', e.target.files?.[0])} />
            </label>
            {backgrounds.map((b) => (
              <div key={b.id} className="studio-art-card">
                <div className="studio-art-preview"><img src={b.url} alt={b.label} /></div>
                <div className="stack tight">
                  <input value={b.label} maxLength={80} onChange={(e) => setBackgrounds((cur) => cur.map((x) => (x.id === b.id ? { ...x, label: e.target.value } : x)))} />
                  <button type="button" className="ghost small-btn danger-text" style={{ alignSelf: 'flex-start' }} onClick={() => { URL.revokeObjectURL(b.url); setBackgrounds((cur) => cur.filter((x) => x.id !== b.id)); }}>Remove</button>
                </div>
              </div>
            ))}
          </div>

          <div className="stack tight">
            <h4>Foreground sprites ({foregrounds.length})</h4>
            {draft.artPrompts.foregrounds.map((prompt, i) => (
              <div key={i} className="studio-item">
                <p className="studio-prompt-text"><strong>Suggested sprite {i + 1}:</strong> {prompt}</p>
                <div className="row tight wrap">
                  <button type="button" className="ghost small-btn" onClick={() => void copyPrompt(`fg-${i}`, prompt)}>
                    {copiedPrompt === `fg-${i}` ? 'Copied' : 'Copy prompt'}
                  </button>
                  {imgModel.trim() && (
                    <button type="button" className="ghost small-btn" disabled={!!imgBusy} onClick={() => void generateArt('fg', prompt, `Character ${i + 1}`)}>
                      {imgBusy === prompt ? 'Generating…' : '✦ Generate'}
                    </button>
                  )}
                </div>
              </div>
            ))}
            <label className="ghost small-btn" style={{ alignSelf: 'flex-start', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
              + Upload foreground sprite (PNG/WebP)
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => void uploadArt('fg', e.target.files?.[0])} />
            </label>
            {foregrounds.map((f) => (
              <div key={f.id} className="studio-art-card">
                <div className="studio-art-preview fg"><img src={f.url} alt={f.label} /></div>
                <div className="stack tight">
                  <input value={f.label} maxLength={80} onChange={(e) => setForegrounds((cur) => cur.map((x) => (x.id === f.id ? { ...x, label: e.target.value } : x)))} />
                  <button type="button" className="ghost small-btn danger-text" style={{ alignSelf: 'flex-start' }} onClick={() => { URL.revokeObjectURL(f.url); setForegrounds((cur) => cur.filter((x) => x.id !== f.id)); }}>Remove</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="studio-footer">
        <ProtectionChoice
          mode={protectionMode}
          onModeChange={setProtectionMode}
          secret={secret}
          onSecretChange={setSecret}
          secure={secure}
          disabled={creating}
        />
        {createError && <p className="warn" role="alert">{createError}</p>}
        <div className="row tight wrap">
          <button type="button" disabled={!canCreate} onClick={() => void submitStory()}>
            {creating ? (protectionMode === 'local' ? 'Creating…' : 'Encrypting & creating…') : '✦ Create & Play Story'}
          </button>
          <button type="button" className="ghost" disabled={creating} onClick={handleClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
