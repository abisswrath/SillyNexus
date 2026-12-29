import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CodexCategory, PlayStyle, Scenery, SceneTime, Settings, Story } from '../core/types.ts';
import { CharacterContextControls, StartingSheetControls, setOpt } from './ContextControls.tsx';
import { StartingSheetField } from './SheetEditor.tsx';
import { CODEX_CATEGORIES } from '../core/types.ts';
import { SCENERIES, TIMES } from '../core/scene.ts';
import { DEFAULT_PLAY_STYLE } from '../core/playStyle.ts';
import { authoredOpening, MAX_CAST } from '../core/factory.ts';
import { buildRequest, estimateTokens } from '../core/prompts.ts';
import {
  MAX_DRAFT_OPENINGS,
  STUDIO_BLUEPRINTS,
  buildStoryFromStudio,
  draftHasText,
  keepStoryline,
  keptStoryline,
  requestStudioDraft,
  type StudioConcept,
  type StudioDraft,
  type StudioMediaBundle,
} from '../core/storyStudio.ts';
import { characterLibrary, type LibraryCharacter } from '../core/characterLibrary.ts';
import { masterVault } from '../core/masterVault.ts';
import { requestGenerate, requestGenerateImage } from '../api.ts';
import { validateEndpoint } from '../core/endpoint.ts';
import { fromBase64, sniffImage } from '../core/media.ts';
import { optimizeImage, optimizeUploadsEnabled } from '../core/imageOptimize.ts';
import { fmtUsd } from '../core/spend.ts';
import type { VaultMediaItem } from '../core/vaultEnvelope.ts';
import { Field, handleTablistKeyDown } from './common.tsx';
import { KeysField } from './KeysField.tsx';
import { ModelAnswer } from './ModelAnswer.tsx';
import { PlayStyleEditor } from './PlayStyleEditor.tsx';
import { emptySecret } from './VaultDialog.tsx';
import { initialProtectionMode, ProtectionChoice, protectionReady, type ProtectionMode } from './ProtectionChoice.tsx';
import { Icon } from './icons.tsx';
import { StoryArchitectPanel } from './StoryArchitectPanel.tsx';
import { noPolicy, policyChoiceReady, PolicyOption, type PolicyChoice } from './AppPolicyPanel.tsx';
import { attachPolicy, resolvePolicy } from '../core/appPolicy.ts';
import type { ArchitectMediaAddItem, ArchitectSettingsPatch, ArchitectStoryCatalogItem } from '../core/storyArchitect.ts';
import { ExpansionPacksPanel } from './ExpansionPacksPanel.tsx';
import './CharacterLibrary.css';
import './StoryStudio.css';
import './StorylineCreator.css';

type CreatorTab = 'architect' | 'story' | 'media' | 'casts' | 'advanced' | 'save';

interface StagedAsset {
  id: string;
  label: string;
  character?: string;
  sourceCharId?: string;
  type: string;
  bytes: Uint8Array;
  url: string;
}

export interface StorylineCreatorProps {
  settings: Settings;
  apiKey: string;
  hasKey: boolean;
  defaultPlayStyle: PlayStyle;
  masterUnlocked: boolean;
  secure?: boolean;
  remoteOn: boolean;
  disabled: boolean;
  existingStories?: ArchitectStoryCatalogItem[];
  onReadExistingStory?: (id: string, password?: string) => Promise<{ ok: true; story: Story } | { ok: false; needsPassword?: boolean; title?: string; reason: string }>;
  onPatchSettings?: (patch: ArchitectSettingsPatch) => Promise<{ ok: true; applied: string[] } | { ok: false; reason: string }>;
  onCreate: (story: Story, media: VaultMediaItem[], protection: { mode: ProtectionMode; password?: string; recovery?: boolean }) => Promise<string | null>;
  onCancel?: () => void;
}

function randomHex32(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function blobToAsset(file: Blob, label: string, character?: string, sourceCharId?: string): Promise<StagedAsset | string> {
  const opt = await optimizeImage(file, { enabled: optimizeUploadsEnabled() });
  const sniff = sniffImage(opt.bytes);
  if (!sniff.ok) return sniff.reason;
  return {
    id: randomHex32(),
    label: label.slice(0, 80) || 'Artwork',
    ...(character ? { character } : {}),
    ...(sourceCharId ? { sourceCharId } : {}),
    type: sniff.type,
    bytes: opt.bytes,
    url: URL.createObjectURL(new Blob([opt.bytes as BlobPart], { type: sniff.type })),
  };
}

function emptyDraft(playStyle: PlayStyle): StudioDraft {
  return {
    title: '',
    premise: '',
    narratorPrompt: '',
    scenery: 'harbor',
    time: 'dusk',
    playStyle,
    mechanicsPack: 'none',
    cast: [],
    codex: [],
    openings: [{ title: 'Opening 1', narration: '' }],
    artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
  };
}

function linkedCharacter(lc: LibraryCharacter): StudioDraft['cast'][number] {
  return {
    name: lc.name, role: lc.role, appearance: lc.appearance, personality: lc.personality,
    notes: [lc.description, lc.notes].filter(Boolean).join('\n\n'),
    ...(lc.context ? { context: structuredClone(lc.context) } : {}),
    ...(lc.sheet ? { sheet: lc.sheet, sheetOptions: structuredClone(lc.sheetOptions) } : {}),
    isPlayer: lc.isPersona, hue: lc.hue, sourceCharId: lc.id,
  };
}

function reviewedDraft(draft: StudioDraft): StudioDraft {
  return {
    ...draft,
    openings: draft.openings.filter((o) => o.narration.trim().length > 0),
    codex: draft.codex.map((e) => (e.keywords?.length || e.callWhen?.trim() ? e : { ...e, pinned: true })),
  };
}

function OpeningContext({ draft, settings, opening }: { draft: StudioDraft; settings: Settings; opening: string }) {
  const preview = useMemo(() => {
    const story = buildStoryFromStudio(reviewedDraft(draft), { endpoint: settings.baseUrl });
    if (opening.trim()) story.turns = [authoredOpening(opening.trim())];
    return buildRequest(story, settings, story.turns.length ? '' : null);
  }, [draft, settings, opening]);
  if (!preview.ok) return <p className="hint">Cannot preview the opening request: {preview.reason}</p>;
  const counts = preview.body.messages.map((m) => estimateTokens(m.content ?? ''));
  const cast = preview.castReport;
  return (
    <>
      <p className="hint">Estimated message text {opening.trim() ? 'after the selected opening, before your first action' : 'for a generated opening'}. Includes app instructions, not output or cache discounts.</p>
      <table className="sc-token-table">
        <tbody>
          <tr><td>System and fixed story context</td><td>{counts[0]!.toLocaleString('en-US')} tokens</td></tr>
          <tr><td>Opening history</td><td>{counts.slice(1, -1).reduce((sum, n) => sum + n, 0).toLocaleString('en-US')} tokens</td></tr>
          <tr><td>Next message and current details</td><td>{counts.at(-1)!.toLocaleString('en-US')} tokens</td></tr>
          <tr className="total"><td><strong>Estimated Opening Context</strong></td><td><strong>~{counts.reduce((sum, n) => sum + n, 0).toLocaleString('en-US')} tokens</strong></td></tr>
        </tbody>
      </table>
      {cast && cast.rows.length > 0 && <p className="hint">Of this, Dynamic Cast selects ~{(cast.fixedTokens + cast.newTokens + cast.temporaryTokens).toLocaleString('en-US')} of ~{cast.fullTokens.toLocaleString('en-US')} profile tokens for {cast.rows.length} {cast.rows.length === 1 ? 'character' : 'characters'}.</p>}
    </>
  );
}

/** Starting over opens a new form, so nothing of the old one stays behind. */
export function StorylineCreator(props: StorylineCreatorProps) {
  const [round, setRound] = useState(0);
  return <CreatorForm key={round} {...props} onStartOver={() => setRound((n) => n + 1)} />;
}

function CreatorForm({
  settings,
  apiKey,
  hasKey,
  defaultPlayStyle,
  masterUnlocked,
  secure = true,
  remoteOn,
  disabled,
  existingStories = [],
  onReadExistingStory,
  onPatchSettings,
  onCreate,
  onCancel,
  onStartOver,
}: StorylineCreatorProps & { onStartOver: () => void }) {
  const [kept] = useState(() => keptStoryline());
  const [tab, setTab] = useState<CreatorTab>('story');
  const [editingCast, setEditingCast] = useState<number | null>(null);
  const [draft, setDraft] = useState<StudioDraft>(() => kept?.draft ?? emptyDraft(defaultPlayStyle ?? DEFAULT_PLAY_STYLE));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [advancedStoryMode, setAdvancedStoryMode] = useState(!!kept?.draft.narratorPrompt);
  const [previewPremise, setPreviewPremise] = useState(false);
  const [openingIdx, setOpeningIdx] = useState(0);
  const [previewOpening, setPreviewOpening] = useState(false);

  // AI Architect & Blueprints drawer inside Story tab
  const [aiOpen, setAiOpen] = useState(false);
  const [concept, setConcept] = useState<StudioConcept>({
    idea: kept?.idea ?? '',
    genre: kept?.genre ?? 'Isekai Fantasy',
    tone: kept?.tone ?? 'Expressive anime / light-novel feel',
    language: '',
    openingCount: 2,
    playStyle: defaultPlayStyle ?? DEFAULT_PLAY_STYLE,
    mechanicsPack: 'none',
  });
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genCost, setGenCost] = useState<string | null>(null);
  const [modelText, setModelText] = useState('');
  const templateRef = useRef<StudioDraft | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Media state
  const [cover, setCover] = useState<StagedAsset | null>(null);
  const [backgrounds, setBackgrounds] = useState<StagedAsset[]>([]);
  const [foregrounds, setForegrounds] = useState<StagedAsset[]>([]);
  const mediaPickerOn = draft.packs?.theatre ?? true;
  const [artError, setArtError] = useState<string | null>(null);
  const [imgModel, setImgModel] = useState('');
  const [imgBusy, setImgBusy] = useState<string | null>(null);
  const coverRef = useRef<HTMLInputElement>(null);
  const bgRef = useRef<HTMLInputElement>(null);
  const fgRef = useRef<HTMLInputElement>(null);

  // Linked Character Library IDs
  const master = useSyncExternalStore(masterVault.subscribe, masterVault.getSnapshot);
  const libSnap = useSyncExternalStore(characterLibrary.subscribe, characterLibrary.getSnapshot);
  const [linkedCharIds, setLinkedCharIds] = useState<string[]>(() => kept?.draft.cast.flatMap((c) => c.sourceCharId ?? []) ?? []);
  const linkedIdsRef = useRef<string[]>([]);
  linkedIdsRef.current = linkedCharIds;
  const mountedRef = useRef(true);
  const imgAbortRef = useRef<AbortController | null>(null);
  const genBusyRef = useRef(false);
  const creatingRef = useRef(false);

  // Protection & Save
  const [protectionMode, setProtectionMode] = useState<ProtectionMode>(() => initialProtectionMode(masterUnlocked, settings.encryptByDefault));
  const [secret, setSecret] = useState({ ...emptySecret });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [policy, setPolicy] = useState<PolicyChoice>(noPolicy);

  useEffect(() => {
    setProtectionMode((prev) => {
      if (masterUnlocked && prev !== 'master') return 'master';
      if (!masterUnlocked && prev === 'master') return settings.encryptByDefault && secure ? 'password' : 'local';
      return prev;
    });
  }, [masterUnlocked, settings.encryptByDefault, secure]);
  useEffect(() => {
    void characterLibrary.ensureUnlocked(remoteOn).catch(() => {});
  }, [master.unlocked, master.configured, remoteOn]);

  const urlsRef = useRef<string[]>([]);
  useEffect(() => {
    urlsRef.current = [...(cover ? [cover.url] : []), ...backgrounds.map((b) => b.url), ...foregrounds.map((f) => f.url)];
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

  // This screen goes away when a story opens, so its text is kept outside it: in this browser, or only in memory when
  // the player's stories are encrypted.
  const inBrowser = protectionMode === 'local' && !master.configured;
  const ownImages = [cover, ...backgrounds, ...foregrounds].filter((a) => a && !a.sourceCharId).length;
  const hasText = draftHasText(draft) || !!concept.idea.trim();
  const [noRoom, setNoRoom] = useState(false);
  const finishedRef = useRef(false);
  const keepNowRef = useRef(() => {});
  useEffect(() => {
    let waiting = true;
    const keep = () => {
      if (!waiting || finishedRef.current) return;
      waiting = false;
      setNoRoom(!keepStoryline(hasText ? { draft, idea: concept.idea, genre: concept.genre, tone: concept.tone, images: ownImages } : null, inBrowser));
    };
    keepNowRef.current = keep;
    const timer = setTimeout(keep, 400);
    return () => clearTimeout(timer);
  }, [draft, concept.idea, concept.genre, concept.tone, hasText, ownImages, inBrowser]);
  useEffect(() => {
    const keep = () => keepNowRef.current();
    window.addEventListener('pagehide', keep);
    return () => {
      window.removeEventListener('pagehide', keep);
      keep();
    };
  }, []);
  const forgetText = () => {
    finishedRef.current = true;
    keepStoryline(null, inBrowser);
  };
  const startOver = () => {
    if (!window.confirm('Start over? The text and images on this screen will be deleted.')) return;
    forgetText();
    onStartOver();
  };

  /** A template nobody has changed can be loaded again, so it may go without asking. */
  const mayReplaceText = () => draftRef.current === templateRef.current || !draftHasText(draftRef.current)
    || window.confirm('This replaces the title, premise, characters, lorebook and openings you have now. Your images stay. Continue?');

  const loadBlueprint = (bp: (typeof STUDIO_BLUEPRINTS)[number]) => {
    if (!mayReplaceText()) return;
    templateRef.current = structuredClone(bp.draft);
    setDraft(templateRef.current);
    setOpeningIdx(0);
    setGenError(null);
    setAiOpen(false);
  };

  const runAiArchitect = async () => {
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
      const answer = await requestStudioDraft(
        { ...concept, playStyle: before.playStyle, language: before.playStyle.language ?? '' },
        settings,
        (body) => requestGenerate(ep.url, apiKey, body, ac.signal),
      );
      if (!mountedRef.current || ac.signal.aborted) return;
      if (typeof answer.costUsd === 'number') setGenCost(fmtUsd(answer.costUsd));
      if (!answer.ok) {
        setGenError(answer.message);
        if (answer.text) setModelText(answer.text);
        setAiOpen(true);
        return;
      }
      // Written after the first question, while the model was working.
      if (draftRef.current !== before && !window.confirm('You changed the storyline while the AI was writing. Replace your text with the new draft?')) {
        setGenError('Your text was kept. The draft from the AI is below.');
        setModelText(JSON.stringify(answer.draft, null, 2));
        setAiOpen(true);
        return;
      }
      setDraft(answer.draft);
      setModelText('');
      setOpeningIdx(0);
      setAiOpen(false);
    } catch (err) {
      if (mountedRef.current && !ac.signal.aborted) setGenError(err instanceof Error ? err.message : 'Storyline generation failed.');
    } finally {
      genBusyRef.current = false;
      if (mountedRef.current) setGenerating(false);
    }
  };

  const uploadFiles = async (slot: 'cover' | 'bg' | 'fg', files: FileList | File[]) => {
    const list = [...files];
    if (!list.length) return;
    setArtError(null);
    for (const file of list) {
      const label = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Artwork';
      const asset = await blobToAsset(file, label);
      if (typeof asset === 'string') { if (mountedRef.current) setArtError(asset); continue; }
      if (!mountedRef.current) { URL.revokeObjectURL(asset.url); return; }
      if (slot === 'cover') {
        setCover((prev) => { if (prev) URL.revokeObjectURL(prev.url); return asset; });
        break;
      } else if (slot === 'bg') {
        setBackgrounds((cur) => [...cur, asset]);
      } else {
        setForegrounds((cur) => [...cur, asset]);
      }
    }
  };

  const generateArt = async (slot: 'cover' | 'bg' | 'fg', prompt: string, label: string) => {
    const ep = validateEndpoint(settings.baseUrl);
    if (!ep.ok) { setArtError(ep.reason); return; }
    if (!imgModel.trim()) { setArtError('Enter an image model ID first (e.g. flux-schnell or demo-image-gen).'); return; }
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
      const asset = await blobToAsset(new Blob([bytes as BlobPart], { type: r.type }), label);
      if (typeof asset === 'string') { if (mountedRef.current) setArtError(asset); return; }
      if (!mountedRef.current || ac.signal.aborted) { URL.revokeObjectURL(asset.url); return; }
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

  const toggleLinkCharacter = async (lc: LibraryCharacter) => {
    if (linkedIdsRef.current.includes(lc.id)) {
      const nextIds = linkedIdsRef.current.filter((x) => x !== lc.id);
      linkedIdsRef.current = nextIds;
      setLinkedCharIds(nextIds);
      // Remove ONLY cast entries linked from this library character — never delete manually authored characters with the same name.
      setDraft((d) => ({ ...d, cast: d.cast.filter((c) => c.sourceCharId !== lc.id) }));
      setForegrounds((fgs) => {
        for (const f of fgs) if (f.sourceCharId === lc.id) URL.revokeObjectURL(f.url);
        return fgs.filter((f) => f.sourceCharId !== lc.id);
      });
      setBackgrounds((bgs) => {
        for (const b of bgs) if (b.sourceCharId === lc.id) URL.revokeObjectURL(b.url);
        return bgs.filter((b) => b.sourceCharId !== lc.id);
      });
      return;
    }

    const nextIds = [...linkedIdsRef.current, lc.id];
    linkedIdsRef.current = nextIds;
    setLinkedCharIds(nextIds);
    setDraft((d) => ({
      ...d,
      cast: [
        ...(lc.isPersona ? d.cast.map((x) => ({ ...x, isPlayer: false })) : d.cast),
        linkedCharacter(lc),
      ],
    }));

    await attachArtwork(lc);
  };

  /** Brings the sprites and backgrounds of a linked character from the Character Library. */
  const attachArtwork = async (lc: LibraryCharacter) => {
    const newFgs: StagedAsset[] = [];
    for (const fg of lc.foregrounds) {
      const raw = characterLibrary.getImageBytes(fg.media);
      if (!raw) continue;
      const asset = await blobToAsset(new Blob([raw.bytes as BlobPart], { type: raw.type }), fg.label, lc.name, lc.id);
      if (typeof asset !== 'string') newFgs.push(asset);
    }
    const newBgs: StagedAsset[] = [];
    for (const bg of lc.backgrounds) {
      const raw = characterLibrary.getImageBytes(bg.media);
      if (!raw) continue;
      const asset = await blobToAsset(new Blob([raw.bytes as BlobPart], { type: raw.type }), bg.label, undefined, lc.id);
      if (typeof asset !== 'string') newBgs.push(asset);
    }
    // Discard late assets if user unlinked the character or left the page mid-load.
    if (!mountedRef.current || !linkedIdsRef.current.includes(lc.id)) {
      for (const a of [...newFgs, ...newBgs]) URL.revokeObjectURL(a.url);
      return;
    }
    if (newFgs.length) setForegrounds((cur) => [...cur, ...newFgs]);
    if (newBgs.length) setBackgrounds((cur) => [...cur, ...newBgs]);
  };

  // A kept text remembers which characters were linked. Their images come from the library again once it is open.
  const artworkDueRef = useRef(linkedCharIds.length > 0);
  useEffect(() => {
    if (!artworkDueRef.current || !libSnap.unlocked || libSnap.busy) return;
    artworkDueRef.current = false;
    for (const lc of libSnap.characters) if (linkedIdsRef.current.includes(lc.id)) void attachArtwork(lc);
  }, [libSnap]);

  const addArchitectMedia = async (items: ArchitectMediaAddItem[]): Promise<string[]> => {
    const added: string[] = [];
    for (const item of items) {
      const asset = await blobToAsset(new Blob([item.bytes as BlobPart], { type: item.type }), item.label, item.character);
      if (typeof asset === 'string') continue;
      if (!mountedRef.current) {
        URL.revokeObjectURL(asset.url);
        return added;
      }
      if (item.slot === 'cover') {
        setCover((prev) => { if (prev) URL.revokeObjectURL(prev.url); return asset; });
      } else if (item.slot === 'background') {
        setBackgrounds((cur) => [...cur, asset]);
      } else {
        setForegrounds((cur) => [...cur, asset]);
      }
      added.push(`${item.slot}:${asset.label}`);
    }
    return added;
  };

  const importLibraryByRef = async (namesOrIds: string[]): Promise<{ imported: string[]; missing: string[] }> => {
    const imported: string[] = [];
    const missing: string[] = [];
    const toLink: LibraryCharacter[] = [];
    const nextLinked = new Set(linkedIdsRef.current);
    for (const ref of namesOrIds) {
      const q = ref.trim().toLowerCase();
      const found = libSnap.characters.find((c) => c.id.toLowerCase() === q || c.name.trim().toLowerCase() === q);
      if (!found) { missing.push(ref); continue; }
      if (!nextLinked.has(found.id)) {
        nextLinked.add(found.id);
        toLink.push(found);
      }
      if (!imported.includes(found.name)) imported.push(found.name);
    }
    if (toLink.length > 0) {
      linkedIdsRef.current = [...nextLinked];
      setLinkedCharIds([...nextLinked]);
      setDraft((d) => {
        let cast = [...d.cast];
        for (const lc of toLink) {
          if (lc.isPersona) cast = cast.map((x) => ({ ...x, isPlayer: false }));
          const idx = cast.findIndex((x) => x.name.trim().toLowerCase() === lc.name.trim().toLowerCase());
          const entry = linkedCharacter(lc);
          if (idx >= 0) cast[idx] = entry;
          else cast.push(entry);
        }
        return { ...d, cast };
      });
      const newFgs: StagedAsset[] = [];
      const newBgs: StagedAsset[] = [];
      for (const lc of toLink) {
        for (const fg of lc.foregrounds) {
          const raw = characterLibrary.getImageBytes(fg.media);
          if (!raw) continue;
          const asset = await blobToAsset(new Blob([raw.bytes as BlobPart], { type: raw.type }), fg.label, lc.name, lc.id);
          if (typeof asset !== 'string') newFgs.push(asset);
        }
        for (const bg of lc.backgrounds) {
          const raw = characterLibrary.getImageBytes(bg.media);
          if (!raw) continue;
          const asset = await blobToAsset(new Blob([raw.bytes as BlobPart], { type: raw.type }), bg.label, undefined, lc.id);
          if (typeof asset !== 'string') newBgs.push(asset);
        }
      }
      if (!mountedRef.current) {
        for (const a of [...newFgs, ...newBgs]) URL.revokeObjectURL(a.url);
        return { imported, missing };
      }
      if (newFgs.length) setForegrounds((cur) => [...cur, ...newFgs]);
      if (newBgs.length) setBackgrounds((cur) => [...cur, ...newBgs]);
    }
    return { imported, missing };
  };

  const submitStory = async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const mediaBundle: StudioMediaBundle = {
        ...(cover ? { cover: { id: cover.id, type: cover.type, bytes: cover.bytes } } : {}),
        backgrounds: backgrounds.map((b) => ({ label: b.label, id: b.id, type: b.type, bytes: b.bytes })),
        foregrounds: foregrounds.map((f) => ({ label: f.label, character: f.character, id: f.id, type: f.type, bytes: f.bytes })),
      };
      let story = buildStoryFromStudio(reviewedDraft(draft), {
        endpoint: settings.baseUrl,
        mediaPicker: mediaPickerOn && (backgrounds.length > 0 || foregrounds.length > 0),
        media: mediaBundle,
      });
      if (policy.on) {
        try { story = attachPolicy(story, await resolvePolicy(policy.password)); }
        catch (e) {
          if (mountedRef.current) setCreateError(e instanceof Error ? e.message : 'The app global policy could not be read.');
          return;
        }
      }
      const vaultMedia: VaultMediaItem[] = [
        ...(cover ? [{ id: cover.id, type: cover.type, bytes: cover.bytes }] : []),
        ...backgrounds.map((b) => ({ id: b.id, type: b.type, bytes: b.bytes })),
        ...foregrounds.map((f) => ({ id: f.id, type: f.type, bytes: f.bytes })),
      ];
      const err = await onCreate(story, vaultMedia, {
        mode: protectionMode,
        ...(protectionMode === 'password' ? { password: secret.password, recovery: secret.recovery } : {}),
      });
      if (!err) forgetText();
      if (!mountedRef.current) return;
      if (err) setCreateError(err);
      else { setSecret({ ...emptySecret }); setPolicy(noPolicy); }
    } catch (e) {
      if (mountedRef.current) setCreateError(e instanceof Error ? e.message : 'Could not create the storyline.');
    } finally {
      creatingRef.current = false;
      if (mountedRef.current) setCreating(false);
    }
  };

  const safeOpeningIdx = Math.min(openingIdx, Math.max(0, draft.openings.length - 1));
  const curOpening = draft.openings[safeOpeningIdx] ?? { title: 'Opening 1', narration: '' };
  const npcLib = libSnap.characters.filter((c) => !c.isPersona);
  const personaLib = libSnap.characters.filter((c) => c.isPersona);

  const readinessChecks = [
    { label: 'Title & Premise written', done: !!draft.title.trim() && !!draft.premise.trim() },
    { label: `At least 1 opening message (${draft.openings.filter((o) => o.narration.trim()).length})`, done: draft.openings.some((o) => o.narration.trim()) },
    { label: `Cast members attached (${draft.cast.length})`, done: draft.cast.length > 0 },
    { label: `Backgrounds (${backgrounds.length})`, done: backgrounds.length > 0 },
    { label: `Foreground sprites (${foregrounds.length})`, done: foregrounds.length > 0 },
  ];
  const readinessPct = Math.round((readinessChecks.filter((x) => x.done).length / readinessChecks.length) * 100);
  const canCreate = !disabled && !creating && !!draft.title.trim() && !!draft.premise.trim() && draft.cast.length <= MAX_CAST
    && protectionReady(protectionMode, masterUnlocked, secret) && policyChoiceReady(policy);

  const tabs: { id: CreatorTab; label: string; icon: 'story' | 'scene' | 'users' | 'settings' | 'studio'; complete?: boolean }[] = [
    { id: 'story', label: 'Story', icon: 'story', complete: !!draft.title.trim() && !!draft.premise.trim() },
    { id: 'architect', label: 'AI Architect', icon: 'studio' },
    { id: 'media', label: `Media (${backgrounds.length + foregrounds.length + (cover ? 1 : 0)})`, icon: 'scene', complete: !!cover || backgrounds.length > 0 || foregrounds.length > 0 },
    { id: 'casts', label: `Casts (${draft.cast.length})`, icon: 'users', complete: draft.cast.length > 0 },
    { id: 'advanced', label: 'Advanced', icon: 'settings', complete: draft.codex.length > 0 || draft.mechanicsPack !== 'none' || !!draft.customMechanics },
    { id: 'save', label: 'Save', icon: 'studio', complete: canCreate },
  ];
  const tabIndex = tabs.findIndex((t) => t.id === tab);

  return (
    <div className="sc-page" data-testid="storyline-creator">
      <div className="sc-head">
        <div>
          <h2>Create Storyline</h2>
          <p className="hint">
            {protectionMode === 'local'
              ? `No password required${remoteOn ? '. Stories sync to your server' : ''}. Choose encryption in Save.`
              : 'Your story and artwork will be encrypted before saving.'}
          </p>
        </div>
        <div className="sc-head-right">
          <span className="sc-readiness-pill" title="Visual Novel readiness across title, opening, cast and artwork">
            <span className="sc-readiness-bar" aria-hidden="true"><span style={{ transform: `scaleX(${readinessPct / 100})` }} /></span>
            <span>{readinessPct}% ready</span>
          </span>
          {onCancel && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                abortRef.current?.abort();
                imgAbortRef.current?.abort();
                onCancel();
              }}
            >
              ‹ Back to Library
            </button>
          )}
        </div>
      </div>

      {kept && (draft === kept.draft || (kept.images > 0 && !ownImages)) && (
        <p className="note" role="status">
          Your unsaved storyline is back.
          {kept.images > 0 && ` Images are not kept: add your ${kept.images === 1 ? 'image' : `${kept.images} images`} again in Media.`}
        </p>
      )}
      {hasText && (
        <div className="sc-kept">
          {noRoom
            ? <p className="warn" role="alert">This browser has no room left to keep your text. Save the storyline before you open a story or reload this page.</p>
            : (
              <p className="hint">
                {inBrowser
                  ? 'Your text is kept in this browser until you save it.'
                  : 'Your text is kept until you reload or close this page. It is not written to this browser, because your stories are encrypted.'}
              </p>
            )}
          <button type="button" className="ghost small-btn" disabled={creating} onClick={startOver}>Start over</button>
        </div>
      )}

      <div className="iz-tabs sc-tabs" role="tablist" aria-label="Create Storyline sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            className={t.complete ? 'is-complete' : undefined}
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => handleTablistKeyDown(e, tabs.map((x) => x.id), tab, setTab)}
          >
            <Icon kind={t.icon} size={18} />
            <span className="sc-tab-label">
              {t.label}
              {t.complete && <span className="sc-tab-dot" aria-hidden="true" />}
            </span>
          </button>
        ))}
      </div>

      {/* TAB: AI ARCHITECT AGENT — kept mounted across tab switches so chat history, undo stack, browser & MCP state persist */}
      <div className={`sc-tab-panel${tab === 'architect' ? ' is-active' : ''}`} hidden={tab !== 'architect'}>
        <StoryArchitectPanel
          settings={settings}
          apiKey={apiKey}
          hasKey={hasKey}
          draft={draft}
          onDraftChange={setDraft}
          coverThumb={cover ? { label: cover.label, url: cover.url } : null}
          backgroundThumbs={backgrounds.map((b) => ({ label: b.label, url: b.url }))}
          foregroundThumbs={foregrounds.map((f) => ({ label: f.label, url: f.url, character: f.character }))}
          onAddMedia={addArchitectMedia}
          onImportLibraryCharacters={importLibraryByRef}
          libraryCharacters={libSnap.characters}
          existingStories={existingStories}
          onReadExistingStory={onReadExistingStory ?? (async () => ({ ok: false, reason: 'Existing story access is unavailable here.' }))}
          onPatchSettings={onPatchSettings}
          imageModel={imgModel}
          onImageModelChange={setImgModel}
          onGoToSave={() => setTab('save')}
          onOpenManualTab={(target) => setTab(target)}
        />
      </div>

      {/* TAB 1: STORY */}
      {tab === 'story' && (
        <div className="stack sc-tab-panel sc-manuscript is-active">
          <div className="sc-banner">
            <div className="sc-banner-head">
              <div>
                <strong>Start with a draft</strong>
                <p className="hint">Choose a free template or work with the AI Architect. You can edit every field below.</p>
              </div>
              <div className="row tight wrap">
                <button type="button" className="primary small-btn" onClick={() => setTab('architect')}><Icon kind="studio" size={17} />Open AI Architect Agent</button>
                <button type="button" className="ghost" aria-expanded={aiOpen} onClick={() => setAiOpen((v) => !v)}>
                  {aiOpen ? 'Hide Templates' : 'Templates / 1-Shot'}
                </button>
              </div>
            </div>
            {aiOpen && (
              <div className="stack">
                <div className="studio-blueprints">
                  {STUDIO_BLUEPRINTS.map((bp) => (
                    <button key={bp.id} type="button" className="studio-bp" onClick={() => loadBlueprint(bp)}>
                      <span className="studio-bp-tag">{bp.tag}</span>
                      <strong>{bp.label}</strong>
                      <p>{bp.summary}</p>
                    </button>
                  ))}
                </div>
                <div className="iz-card">
                  <h4>Generate with AI (1 call · model: <code>{settings.model || 'not set'}</code>)</h4>
                  <textarea
                    rows={3}
                    placeholder="Describe your storyline idea, characters, setting, factions, or tone…"
                    value={concept.idea}
                    onChange={(e) => setConcept((c) => ({ ...c, idea: e.target.value }))}
                  />
                  <div className="studio-grid-2">
                    <Field label="Genre"><input value={concept.genre} onChange={(e) => setConcept((c) => ({ ...c, genre: e.target.value }))} /></Field>
                    <Field label="Tone"><input value={concept.tone} onChange={(e) => setConcept((c) => ({ ...c, tone: e.target.value }))} /></Field>
                  </div>
                  {genError && <p className="warn" role="alert">{genError}</p>}
                  {modelText && <ModelAnswer text={modelText} />}
                  <div className="row tight wrap">
                    <button type="button" disabled={generating || !concept.idea.trim()} onClick={() => void runAiArchitect()}>
                      {generating ? 'Drafting storyline…' : '✦ Generate Storyline Draft'}
                    </button>
                    {generating && <button type="button" className="ghost" onClick={() => abortRef.current?.abort()}>Stop</button>}
                    {genCost && <span className="hint">Draft cost: {genCost}</span>}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="iz-card">
            <h3>Story world</h3>
            <Field label="Storyline Title *">
              <input maxLength={200} placeholder="e.g. City of Fallen Lanterns" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </Field>
            <PlayStyleEditor
              label="Perspective & Roleplay Style"
              value={draft.playStyle}
              onChange={(playStyle) => setDraft({ ...draft, playStyle })}
            />
            <div className="iz-row-head">
              <div>
                <h3>Premise &amp; Storyline World *</h3>
                <p className="hint">Sent to the AI narrator to frame the world, stakes, and situation.</p>
              </div>
              <button type="button" className="ghost small-btn" onClick={() => setPreviewPremise((v) => !v)}>
                {previewPremise ? 'Edit' : 'Preview'}
              </button>
            </div>
            {previewPremise ? (
              <div className="iz-preview-box">{draft.premise || 'No premise written yet.'}</div>
            ) : (
              <textarea
                aria-label="Premise and storyline world"
                rows={7}
                placeholder="Describe where {{user}} begins, the core conflict, atmosphere, and rules of the world…"
                value={draft.premise}
                onChange={(e) => setDraft({ ...draft, premise: e.target.value })}
              />
            )}
            <div className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <button type="button" className="iz-token-chip" onClick={() => setDraft((d) => ({ ...d, premise: `${d.premise}${d.premise && !d.premise.endsWith(' ') ? ' ' : ''}{{user}}` }))}>{'{{user}}'}</button>
              <span className="hint">~{estimateTokens(draft.premise.trim())} tokens</span>
            </div>

            <div className="iz-row-head" style={{ paddingTop: 6, borderTop: '1px solid var(--line)' }}>
              <div>
                <strong>Advanced Mode</strong>
                <p className="hint">Add custom narrator voice, pacing or formatting instructions.</p>
              </div>
              <label className="switch">
                <input type="checkbox" aria-label="Advanced Mode" checked={advancedStoryMode} onChange={(e) => setAdvancedStoryMode(e.target.checked)} />
              </label>
            </div>
            {advancedStoryMode && (
              <Field label="Storyteller style" hint="Adds voice and pacing to the Storyteller prompt. Play mode, character control and pack instructions are handled separately.">
                <textarea rows={4} placeholder="Keep the prose atmospheric and the dialogue understated…" value={draft.narratorPrompt} onChange={(e) => setDraft({ ...draft, narratorPrompt: e.target.value })} />
              </Field>
            )}
          </div>

          <div className="iz-card">
            <div className="iz-row-head">
              <div>
                <h3>First Messages</h3>
                <p className="hint">Write the first scene. Add alternatives to let the player choose an opening.</p>
              </div>
              <div className="sc-opening-pills">
                {draft.openings.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    className="sc-opening-pill"
                    aria-label={`Select opening ${i + 1}`}
                    aria-pressed={i === safeOpeningIdx}
                    onClick={() => setOpeningIdx(i)}
                  >
                    {i + 1}
                  </button>
                ))}
                {draft.openings.length < MAX_DRAFT_OPENINGS && (
                  <button
                    type="button"
                    className="sc-opening-pill"
                    aria-label="Add alternate opening"
                    onClick={() => {
                      const next = [...draft.openings, { title: `Opening ${draft.openings.length + 1}`, narration: '' }];
                      setDraft({ ...draft, openings: next });
                      setOpeningIdx(next.length - 1);
                    }}
                  >
                    +
                  </button>
                )}
              </div>
            </div>
            <div className="row tight" style={{ alignItems: 'flex-end' }}>
              <Field label={`Opening ${safeOpeningIdx + 1} Title`}>
                <input
                  value={curOpening.title}
                  onChange={(e) => setDraft({ ...draft, openings: draft.openings.map((o, i) => (i === safeOpeningIdx ? { ...o, title: e.target.value } : o)) })}
                />
              </Field>
              <button type="button" className="ghost small-btn" onClick={() => setPreviewOpening((v) => !v)}>
                {previewOpening ? 'Edit' : 'Preview'}
              </button>
              {draft.openings.length > 1 && (
                <button
                  type="button"
                  className="ghost small-btn danger-text"
                  onClick={() => {
                    const next = draft.openings.filter((_, i) => i !== safeOpeningIdx);
                    setDraft({ ...draft, openings: next });
                    setOpeningIdx(Math.max(0, safeOpeningIdx - 1));
                  }}
                >
                  Delete
                </button>
              )}
            </div>
            {previewOpening ? (
              <div className="iz-preview-box">{curOpening.narration || 'Empty opening.'}</div>
            ) : (
              <textarea
                aria-label={`Opening ${safeOpeningIdx + 1} narration`}
                rows={7}
                placeholder="Write the opening scene that kicks off the roleplay…"
                value={curOpening.narration}
                onChange={(e) => setDraft({ ...draft, openings: draft.openings.map((o, i) => (i === safeOpeningIdx ? { ...o, narration: e.target.value } : o)) })}
              />
            )}
            <div className="row tight" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                className="iz-token-chip"
                onClick={() => setDraft({
                  ...draft,
                  openings: draft.openings.map((o, i) => (i === safeOpeningIdx ? { ...o, narration: `${o.narration}${o.narration && !o.narration.endsWith(' ') ? ' ' : ''}{{user}}` } : o)),
                })}
              >
                {'{{user}}'}
              </button>
              <span className="hint">~{estimateTokens(curOpening.narration.trim())} tokens</span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: MEDIA (1 background + 1 foreground, NO soundtrack) */}
      {tab === 'media' && (
        <div className="stack sc-tab-panel is-active">
          {artError && <p className="warn" role="alert">{artError}</p>}
          <p className="hint">Images are not kept with your text. Save the storyline before you open a story or reload this page.</p>

          <div className="iz-card">
            <h3>Cover Preview</h3>
            <div className="iz-cover-box">
              <div className="iz-cover-preview">
                {cover ? (
                  <img className="ch-bg" src={cover.url} alt="Story cover" />
                ) : backgrounds[0] || foregrounds[0] ? (
                  <>
                    {backgrounds[0] && <img className="ch-bg" src={backgrounds[0].url} alt="" />}
                    {foregrounds[0] && <img className="ch-fg" src={foregrounds[0].url} alt="" />}
                  </>
                ) : (
                  <span>2:3 Auto Cover</span>
                )}
              </div>
              <div className="stack tight">
                <div className="row tight wrap">
                  <button type="button" className="ghost" onClick={() => coverRef.current?.click()}>
                    {cover ? 'Replace Custom Cover' : 'Upload Custom Cover'}
                  </button>
                  {cover && (
                    <button type="button" className="ghost danger-text" onClick={() => { URL.revokeObjectURL(cover.url); setCover(null); }}>
                      Remove cover
                    </button>
                  )}
                </div>
                <input ref={coverRef} type="file" accept="image/*" hidden onChange={(e) => { if (e.target.files) void uploadFiles('cover', e.target.files); e.target.value = ''; }} />
                <p className="hint">Cover automatically previews your first foreground over your first background when no custom cover is uploaded.</p>
                {draft.artPrompts.cover && (
                  <div className="row tight wrap" style={{ alignItems: 'center' }}>
                    <input style={{ maxWidth: 220 }} placeholder="Image model ID (optional)" value={imgModel} onChange={(e) => setImgModel(e.target.value)} />
                    <button type="button" className="ghost small-btn" disabled={!!imgBusy} onClick={() => void generateArt('cover', draft.artPrompts.cover, 'Story cover')}>
                      {imgBusy === draft.artPrompts.cover ? 'Generating…' : 'Generate cover'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <details className="iz-card" open>
            <summary className="iz-row-head" style={{ cursor: 'pointer', listStyle: 'none' }}>
              <h3>Backgrounds</h3>
              <span className="tag">{backgrounds.length}</span>
            </summary>
            <p className="hint">Locations &amp; atmosphere scenes (2:3 vertical works best in Theater VN mode). The AI picker switches them dynamically by label.</p>
            <div>
              <button type="button" className="ghost" onClick={() => bgRef.current?.click()}>+ Add backgrounds</button>
              <input ref={bgRef} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) void uploadFiles('bg', e.target.files); e.target.value = ''; }} />
            </div>
            {backgrounds.length > 0 && (
              <ul className="iz-media-grid">
                {backgrounds.map((b, i) => (
                  <li key={b.id} className="iz-media-tile">
                    <div className="iz-media-frame"><img src={b.url} alt={b.label} /></div>
                    <input value={b.label} onChange={(e) => setBackgrounds((cur) => cur.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))} />
                    <button type="button" className="ghost small-btn danger-text" onClick={() => { URL.revokeObjectURL(b.url); setBackgrounds((cur) => cur.filter((_, idx) => idx !== i)); }}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          </details>

          <details className="iz-card" open>
            <summary className="iz-row-head" style={{ cursor: 'pointer', listStyle: 'none' }}>
              <h3>Foregrounds (Character Sprites)</h3>
              <span className="tag">{foregrounds.length}</span>
            </summary>
            <p className="hint">Transparent PNG/WebP character expressions &amp; poses. Linked characters from your Character Library bring all their sprites here automatically.</p>
            <div>
              <button type="button" className="ghost" onClick={() => fgRef.current?.click()}>+ Add foreground sprites</button>
              <input ref={fgRef} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) void uploadFiles('fg', e.target.files); e.target.value = ''; }} />
            </div>
            {foregrounds.length > 0 && (
              <ul className="iz-media-grid">
                {foregrounds.map((f, i) => (
                  <li key={f.id} className="iz-media-tile">
                    <div className="iz-media-frame fg"><img src={f.url} alt={f.label} /></div>
                    <input value={f.label} placeholder="e.g. Lyra - smile" onChange={(e) => setForegrounds((cur) => cur.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))} />
                    <select
                      aria-label={`Character for ${f.label}`}
                      value={f.character ?? ''}
                      onChange={(e) => setForegrounds((cur) => cur.map((x, idx) => (idx === i ? { ...x, character: e.target.value || undefined } : x)))}
                    >
                      <option value="">Any character</option>
                      {draft.cast.map((c, ci) => <option key={ci} value={c.name}>{c.name || `Character ${ci + 1}`}</option>)}
                    </select>
                    <button type="button" className="ghost small-btn danger-text" onClick={() => { URL.revokeObjectURL(f.url); setForegrounds((cur) => cur.filter((_, idx) => idx !== i)); }}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          </details>

          <div className="iz-card">
            <div className="iz-row-head">
              <div>
                <h3>Media Picker AI</h3>
                <p className="hint">Automatically selects the best 1 background + 1 foreground sprite after each reply.</p>
              </div>
              <label className="switch">
                <input type="checkbox" checked={mediaPickerOn} onChange={(e) => setDraft({ ...draft, packs: { ...draft.packs, theatre: e.target.checked } })} />
              </label>
            </div>
            <div className="sc-media-summary">
              <div className="sc-media-stat"><span>Backgrounds</span><strong>{backgrounds.length}</strong></div>
              <div className="sc-media-stat"><span>Foregrounds</span><strong>{foregrounds.length}</strong></div>
              <div className="sc-media-stat"><span>Default fallback</span><strong>{draft.scenery} · {draft.time}</strong></div>
            </div>
            <div className="studio-grid-2">
              <Field label="Fallback scenery">
                <select value={draft.scenery} onChange={(e) => setDraft({ ...draft, scenery: e.target.value as Scenery })}>
                  {SCENERIES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="Fallback lighting">
                <select value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value as SceneTime })}>
                  {TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: CASTS (Link Character Library + Player Personas + inline cast) */}
      {tab === 'casts' && (
        <div className="stack sc-tab-panel is-active">
          <div className="iz-card">
            <div className="iz-row-head">
              <div>
                <h3>Link Characters from Character Library</h3>
                <p className="hint">
                  {libSnap.unlocked
                    ? 'Click any character below to attach their profile, sprites and backgrounds straight to this storyline.'
                    : 'Open the Characters tab (with Master Vault or local mode) to link reusable characters.'}
                </p>
              </div>
              <span className="tag">{npcLib.length} available</span>
            </div>
            {libSnap.unlocked && npcLib.length > 0 && (
              <div className="sc-cast-pick-grid">
                {npcLib.map((lc) => {
                  const linked = linkedCharIds.includes(lc.id);
                  const url = characterLibrary.mediaUrl(lc.cover ?? lc.foregrounds[0]?.media);
                  return (
                    <button key={lc.id} type="button" className={`sc-cast-pick${linked ? ' linked' : ''}`} onClick={() => void toggleLinkCharacter(lc)}>
                      <span className="sc-cast-thumb">{url ? <img src={url} alt="" /> : lc.name.slice(0, 2).toUpperCase()}</span>
                      <span className="sc-cast-meta">
                        <strong>{lc.name}</strong>
                        <span>{lc.role || 'Character'} · {lc.foregrounds.length} sprites</span>
                      </span>
                      <span className="tag">{linked ? 'Linked ✓' : '+ Link'}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {libSnap.unlocked && personaLib.length > 0 && (
              <>
                <h4>Player Personas</h4>
                <div className="sc-cast-pick-grid">
                  {personaLib.map((lc) => {
                    const linked = linkedCharIds.includes(lc.id);
                    const url = characterLibrary.mediaUrl(lc.cover ?? lc.foregrounds[0]?.media);
                    return (
                      <button key={lc.id} type="button" className={`sc-cast-pick${linked ? ' linked' : ''}`} onClick={() => void toggleLinkCharacter(lc)}>
                        <span className="sc-cast-thumb">{url ? <img src={url} alt="" /> : lc.name.slice(0, 2).toUpperCase()}</span>
                        <span className="sc-cast-meta">
                          <strong>{lc.name}</strong>
                          <span>Player Persona · {lc.foregrounds.length} sprites</span>
                        </span>
                        <span className="tag">{linked ? 'Linked ✓' : '+ Link'}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          <div className="iz-card">
            <div className="iz-row-head">
              <h3>Storyline Cast ({draft.cast.length})</h3>
              <button
                type="button"
                className="ghost"
                disabled={draft.cast.length >= MAX_CAST}
                onClick={() => {
                  setEditingCast(draft.cast.length);
                  setDraft({
                    ...draft,
                    cast: [...draft.cast, { name: '', role: '', appearance: '', personality: '', notes: '', isPlayer: false, hue: Math.floor(Math.random() * 360) }],
                  });
                }}
              >
                + Add custom character
              </button>
            </div>
            {draft.cast.length === 0 && <p className="hint">No cast members yet. Link characters above or add a story-specific character.</p>}
            {draft.cast.map((c, i) => (
              <details key={i} className="sheet" open={editingCast === i} onToggle={(e) => {
                if (e.target !== e.currentTarget) return;
                const open = e.currentTarget.open;
                setEditingCast((prev) => open ? i : prev === i ? null : prev);
              }}>
                <summary>
                  <span className="swatch" style={{ background: `hsl(${c.hue} 75% 60%)` }} aria-hidden="true" />
                  <strong>{c.name || 'Unnamed character'}</strong>
                  {c.isPlayer && <span className="tag you">Player Persona</span>}
                  {c.role && <span className="hint">{c.role}</span>}
                </summary>
                <div className="stack" style={{ paddingTop: 8 }}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={c.isPlayer}
                      onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => ({ ...x, isPlayer: idx === i ? e.target.checked : e.target.checked ? false : x.isPlayer })) })}
                    />
                    Protagonist (you)
                  </label>
                  {!c.isPlayer && draft.packs?.dynamicCast !== false && (
                    <label className="check">
                      <input type="checkbox" checked={c.present === true} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => idx === i ? { ...x, present: e.target.checked } : x) })} />
                      Present in the opening
                    </label>
                  )}
                  <div className="studio-grid-2">
                    <Field label="Name"><input value={c.name} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)) })} /></Field>
                    <Field label="Role"><input value={c.role} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, role: e.target.value } : x)) })} /></Field>
                  </div>
                  <div className="studio-grid-2">
                    <Field label="Appearance"><textarea rows={2} value={c.appearance} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, appearance: e.target.value } : x)) })} /></Field>
                    <Field label="Personality"><textarea rows={2} value={c.personality} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, personality: e.target.value } : x)) })} /></Field>
                  </div>
                  <Field label="Backstory & AI Notes"><textarea rows={2} value={c.notes} onChange={(e) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? { ...x, notes: e.target.value } : x)) })} /></Field>
                  <StartingSheetField text={c.sheet} onChange={sheet => setDraft({ ...draft, cast: draft.cast.map((x, idx) => idx === i ? { ...x, sheet, sheetOptions: sheet ? x.sheetOptions : undefined } : x) })} />
                  <CharacterContextControls
                    name={c.name}
                    isPlayer={c.isPlayer}
                    enabled={draft.packs?.dynamicCast !== false}
                    context={c.context}
                    onChange={(context) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => (idx === i ? setOpt(x, 'context', context) : x)) })}
                  />
                  {!!c.sheet?.trim() && (
                    <StartingSheetControls text={c.sheet} options={c.sheetOptions}
                      onChange={(value) => setDraft({ ...draft, cast: draft.cast.map((x, idx) => idx === i ? setOpt(x, 'sheetOptions', value) : x) })} />
                  )}
                  <button type="button" className="ghost small-btn danger-text" onClick={() => setDraft({ ...draft, cast: draft.cast.filter((_, idx) => idx !== i) })}>Remove from storyline</button>
                </div>
              </details>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: ADVANCED (Expansion Packs & Keyword Lorebook) */}
      {tab === 'advanced' && (
        <div className="stack sc-tab-panel is-active">
          <div className="iz-card stack">
            <ExpansionPacksPanel
              mode="draft"
              packs={{
                memory: draft.packs?.memory ?? true,
                codex: draft.packs?.codex ?? true,
                sheets: draft.packs?.sheets ?? (draft.sheetsEnabled !== false && (draft.sheetsEnabled === true || draft.mechanicsPack !== 'none' || draft.cast.some((c) => !!c.sheet?.trim()))),
                menus: draft.packs?.menus ?? (draft.menusEnabled !== false),
                theatre: mediaPickerOn,
                notes: draft.packs?.notes ?? true,
                dynamicCast: draft.packs?.dynamicCast ?? true,
                functions: draft.packs?.functions ?? false,
                narratorTools: draft.packs?.narratorTools ?? false,
                impersonate: draft.packs?.impersonate ?? true,
              }}
              dynamicCast={draft.dynamicCast}
              narratorGuide={draft.narratorGuide}
              localRules={draft.localRules}
              onDynamicCast={(dynamicCast) => setDraft({ ...draft, dynamicCast })}
              onNarratorGuide={(narratorGuide) => setDraft({ ...draft, narratorGuide })}
              onLocalRules={(rules) => setDraft(setOpt(draft, 'localRules', rules))}
              onChange={(next) => {
                setDraft({
                  ...draft,
                  packs: next,
                  sheetsEnabled: next.sheets,
                  menusEnabled: next.menus,
                });
              }}
            />
          </div>

          <div className="iz-card">
            <div className="iz-row-head">
              <div>
                <h3>Keyword Lorebook ({draft.codex.length})</h3>
                <p className="hint">Use keywords for automatic mentions or a “Call when” cue for Narrator Tools. Entries with neither are pinned.</p>
              </div>
              <button
                type="button"
                className="ghost"
                onClick={() => setDraft({ ...draft, codex: [...draft.codex, { title: '', category: 'lore', description: '', content: '', pinned: false, keywords: [] }] })}
              >
                + Add lorebook entry
              </button>
            </div>
            {draft.codex.length === 0 && <p className="hint">No lorebook entries yet.</p>}
            {draft.codex.map((entry, i) => (
              <div key={i} className="sheet stack">
                <div className="studio-grid-2">
                  <Field label="Title">
                    <input value={entry.title} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, title: e.target.value } : x)) })} />
                  </Field>
                  <Field label="Category">
                    <select value={entry.category} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, category: e.target.value as CodexCategory } : x)) })}>
                      {CODEX_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </Field>
                </div>
                <KeysField
                  label="Trigger keywords (comma-separated)"
                  placeholder="e.g. academy, council, relic"
                  keys={entry.keywords ?? []}
                  onChange={(keywords) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, keywords } : x)) })}
                />
                <Field label="Call when" hint="For on-demand lookup with Narrator Tools. Pinned entries are already in context.">
                  <input maxLength={240} value={entry.callWhen ?? ''} onChange={e => setDraft({ ...draft, codex: draft.codex.map((x, idx) => idx === i ? { ...x, callWhen: e.target.value } : x) })} />
                </Field>
                <div className="row tight wrap">
                  <label><input type="checkbox" checked={entry.pinned} onChange={e => setDraft({ ...draft, codex: draft.codex.map((x, idx) => idx === i ? { ...x, pinned: e.target.checked } : x) })} /> Pinned</label>
                  <label><input type="checkbox" checked={entry.writable === true} onChange={e => setDraft({ ...draft, codex: draft.codex.map((x, idx) => idx === i ? { ...x, writable: e.target.checked } : x) })} /> LIVE · allow narrator edits</label>
                </div>
                <Field label="Content">
                  <textarea rows={2} value={entry.content} onChange={(e) => setDraft({ ...draft, codex: draft.codex.map((x, idx) => (idx === i ? { ...x, content: e.target.value } : x)) })} />
                </Field>
                <button type="button" className="ghost small-btn danger-text" onClick={() => setDraft({ ...draft, codex: draft.codex.filter((_, idx) => idx !== i) })}>Remove entry</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: SAVE (Token Summary, VN Readiness, Encryption & Launch) */}
      {tab === 'save' && (
        <div className="stack sc-tab-panel is-active">
          <div className="iz-card">
            <h3>Token Summary</h3>
            <OpeningContext draft={draft} settings={settings} opening={curOpening.narration} />
            {draft.cast.length > MAX_CAST && <p className="warn" role="alert">Choose at most {MAX_CAST} characters in Casts before saving.</p>}
          </div>

          <div className="iz-card">
            <div className="iz-vn-head">
              <h3>Visual Novel Readiness</h3>
              <strong>{readinessPct}%</strong>
            </div>
            <div className="iz-vn-bar"><span style={{ transform: `scaleX(${readinessPct / 100})` }} /></div>
            <ul className="sc-check-list">
              {readinessChecks.map((item) => (
                <li key={item.label} className={item.done ? 'done' : undefined}>
                  <span aria-hidden="true">{item.done ? '✓' : '○'}</span>
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="iz-card">
            <PolicyOption value={policy} onChange={setPolicy} unencrypted={protectionMode === 'local'} disabled={creating} />
            <h3>Storage &amp; Protection</h3>
            <ProtectionChoice
              mode={protectionMode}
              onModeChange={setProtectionMode}
              secret={secret}
              onSecretChange={setSecret}
              secure={secure}
              remoteOn={remoteOn}
              disabled={creating}
            />
            {createError && <p className="warn" role="alert">{createError}</p>}
            {(!draft.title.trim() || !draft.premise.trim()) && (
              <p className="hint">Add a Title and Premise on the Story tab to enable Save &amp; Play.</p>
            )}
            <div className="row tight wrap">
              <button type="button" disabled={!canCreate} onClick={() => void submitStory()}>
                {creating ? (protectionMode === 'local' ? 'Saving…' : 'Encrypting & creating…') : '✦ Save & Play Storyline'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="sc-footer-nav">
        <button type="button" className="ghost" disabled={tabIndex <= 0} onClick={() => setTab(tabs[tabIndex - 1]!.id)}>
          ‹ Previous
        </button>
        {tabIndex < tabs.length - 1 ? (
          <button type="button" onClick={() => setTab(tabs[tabIndex + 1]!.id)}>
            Next: {tabs[tabIndex + 1]!.label.replace(/ \(.*\)/, '')} ›
          </button>
        ) : (
          <button type="button" disabled={!canCreate} onClick={() => void submitStory()}>
            {creating ? 'Encrypting…' : '✦ Save & Play Storyline'}
          </button>
        )}
      </div>
    </div>
  );
}
