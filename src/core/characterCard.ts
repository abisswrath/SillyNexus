// SillyTavern-style character cards (V1, V2 `chara_card_v2`, V3 `chara_card_v3`), as JSON or inside a PNG.
// A card becomes an ordinary `sillynexus.story` v2 document, so it goes through the same schema and checks as a package.
import { cleanKeys, KEY_MAX, MAX_KEYS } from './lore.ts';

/** Package path the card's own picture is given; the importer maps it to the stored image. */
export const CARD_AVATAR = 'images/card-avatar.png';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

function decodeBase64Utf8(b64: string): string | null {
  try {
    const bin = atob(b64.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(out);
  } catch {
    return null;
  }
}

/**
 * The card JSON stored in a PNG's text chunks: `ccv3` (V3) is preferred over `chara` (V1/V2).
 * Returns null for a PNG without a card. Compressed `zTXt`/`iTXt` chunks are not used by card tools and are skipped.
 */
export function readCardPng(bytes: Uint8Array): string | null {
  if (!isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: Record<string, string> = {};
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    const type = latin1(bytes.subarray(at + 4, at + 8));
    const start = at + 8;
    const end = start + length;
    if (end + 4 > bytes.length) break;
    if (type === 'tEXt' || type === 'iTXt') {
      const data = bytes.subarray(start, end);
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = latin1(data.subarray(0, nul)).toLowerCase();
        if (keyword === 'chara' || keyword === 'ccv3') {
          let text: string | null = null;
          if (type === 'tEXt') text = latin1(data.subarray(nul + 1));
          else if (data[nul + 1] === 0) {
            // iTXt: keyword\0 flag method language\0 translated\0 text
            let p = nul + 3;
            for (let n = 0; n < 2 && p < data.length; n++) p = data.indexOf(0, p) + 1 || data.length;
            text = latin1(data.subarray(p));
          }
          const json = text === null ? null : decodeBase64Utf8(text);
          if (json) found[keyword] = json;
        }
      }
    }
    if (type === 'IEND') break;
    at = end + 4;
  }
  return found.ccv3 ?? found.chara ?? null;
}

export interface CardBookEntry {
  keys: string[];
  /** Words that keep the entry out: the secondary keys of "NOT ANY". */
  notKeys: string[];
  content: string;
  title: string;
  constant: boolean;
}

export interface CharacterCard {
  spec: 'v1' | 'v2' | 'v3';
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings: string[];
  exampleMessages: string;
  systemPrompt: string;
  postHistory: string;
  /** The Character's Note. */
  note: string;
  book: CardBookEntry[];
  /** Why lorebook entries were left out, and how many. */
  leftOut: Map<string, number>;
  /** Regular expressions among the trigger words of entries that have others. */
  patterns: string[];
  /** What the card has and SillyNexus does not use, in SillyTavern's words. */
  unused: string[];
}

const keyList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).filter((k): k is string => typeof k === 'string' && !!k.trim()).map((k) => k.trim());

/** SillyTavern takes a key as a regular expression when it is written like one: /ghost(ly)?/i. It marks every entry with `use_regex`. */
function isPattern(key: string): boolean {
  const body = /^\/(.+)\/[gimsuy]*$/s.exec(key)?.[1];
  return body !== undefined && !/(?:^|[^\\])\//.test(body);
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function readBook(book: unknown): Pick<CharacterCard, 'book' | 'leftOut' | 'patterns'> & { unused: string[] } {
  const out: CardBookEntry[] = [];
  const leftOut = new Map<string, number>();
  const unused = new Map<string, number>();
  const patterns: string[] = [];
  const add = (counts: Map<string, number>, what: string) => { counts.set(what, (counts.get(what) ?? 0) + 1); };
  const entries = isRec(book) && book.entries && typeof book.entries === 'object' ? Object.values(book.entries) : [];
  entries.forEach((e, i) => {
    if (!isRec(e)) return;
    const content = str(e.content).trim();
    const constant = e.constant === true;
    const all = keyList(e.keys);
    const plain = all.filter((k) => !isPattern(k));
    const keys = cleanKeys(plain);
    if (e.enabled === false) return add(leftOut, 'disabled in the card');
    if (!content) return add(leftOut, 'without text');
    if (!constant && !keys.length) return add(leftOut, all.length ? 'with only regular expressions as trigger words' : 'without trigger words');

    const ext = isRec(e.extensions) ? e.extensions : {};
    const second = !constant && e.selective === true ? keyList(e.secondary_keys) : [];
    // "NOT ALL" of a single word is the same as "NOT ANY". The rest ask for words we cannot require.
    const not = ext.selectiveLogic === 2 || (ext.selectiveLogic === 1 && second.length === 1);
    const notKeys = not ? cleanKeys(second.filter((k) => !isPattern(k))) : [];
    if (notKeys.length < second.length) add(unused, 'conditions on secondary keys');
    if (!constant) {
      patterns.push(...all.filter(isPattern));
      if (plain.length > MAX_KEYS || plain.some((k) => k.length > KEY_MAX)) add(unused, `trigger words beyond ${MAX_KEYS} per entry or ${KEY_MAX} characters`);
    }
    if (ext.useProbability !== false && typeof ext.probability === 'number' && ext.probability < 100) add(unused, 'trigger probability');
    if (typeof ext.position === 'number' && ext.position > 1) add(unused, 'insertion depth');
    if ([ext.sticky, ext.cooldown, ext.delay].some((n) => typeof n === 'number' && n > 0)) add(unused, 'sticky, cooldown or delay');
    if (str(ext.group).trim()) add(unused, 'inclusion groups');
    const title = (str(e.comment) || str(e.name) || keys[0] || `Entry ${i + 1}`).trim();
    out.push({ keys, notKeys, content, title, constant });
  });
  return { book: out, leftOut, patterns, unused: [...unused].map(([what, n], i) => `${what} (${i ? n : `${n} ${n === 1 ? 'entry' : 'entries'}`})`) };
}

/** A parsed card, or null when the JSON is not a character card. */
export function parseCard(data: unknown): CharacterCard | null {
  if (!isRec(data) || data.format !== undefined) return null;
  const spec = data.spec === 'chara_card_v3' ? 'v3' : data.spec === 'chara_card_v2' ? 'v2' : null;
  const d = spec && isRec(data.data) ? data.data : spec ? null : data;
  if (!d || !str(d.name).trim()) return null;
  // A V1 card is a flat object: require the fields that make it recognisably one.
  if (!spec && !('first_mes' in d && ('description' in d || 'personality' in d))) return null;
  const ext = isRec(d.extensions) ? d.extensions : {};
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);
  const { unused: bookUnused, ...book } = readBook(d.character_book);
  const groupGreetings = texts(d.group_only_greetings).length;
  // Every V3 card lists its own picture as an asset.
  const assets = Array.isArray(d.assets) ? d.assets.filter((a) => isRec(a) && !(a.type === 'icon' && a.name === 'main')).length : 0;
  const scripts = Array.isArray(ext.regex_scripts) ? ext.regex_scripts.length : 0;
  return {
    spec: spec ?? 'v1',
    name: str(d.name).trim(),
    description: str(d.description),
    personality: str(d.personality),
    scenario: str(d.scenario),
    firstMessage: str(d.first_mes),
    alternateGreetings: texts(d.alternate_greetings),
    exampleMessages: str(d.mes_example),
    systemPrompt: str(d.system_prompt),
    postHistory: str(d.post_history_instructions),
    note: isRec(ext.depth_prompt) ? str(ext.depth_prompt.prompt) : '',
    ...book,
    unused: [
      ...(str(d.creator_notes).trim() ? ['creator notes'] : []),
      ...(groupGreetings ? [plural(groupGreetings, 'group greeting')] : []),
      ...(assets ? [plural(assets, 'extra asset')] : []),
      ...(scripts ? [plural(scripts, 'regex script')] : []),
      ...(bookUnused.length ? [`in the lorebook, ${bookUnused.join(', ')}`] : []),
    ],
  };
}

/** {{char}} and <BOT> become the character. {{user}} and <USER> wait for the protagonist, who may be chosen later. */
function macros(text: string, name: string): string {
  return text
    .replace(/\{\{\s*original\s*\}\}/gi, '')
    .replace(/\{\{\s*char\s*\}\}|<bot>/gi, () => name)
    .replace(/\{\{\s*user\s*\}\}|<user>/gi, '{{user}}')
    .replace(/\r\n?/g, '\n')
    .trim();
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const listed = (items: readonly string[], max: number) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));

interface CodexDoc { title: string; content: string; category: string; pinned: boolean; keywords?: string[]; negativeKeywords?: string[] }

/**
 * The story document for a card. `avatar` says whether the card's picture is available at CARD_AVATAR.
 * Long descriptions and dialogue samples travel with the profile, not a second permanent Codex copy.
 */
export function cardToStoryDocument(card: CharacterCard, avatar: boolean): { doc: Rec; warnings: string[] } {
  const name = cut(card.name, 120);
  const m = (s: string) => macros(s, name);
  const warnings: string[] = [];
  const codex: CodexDoc[] = [];
  const description = m(card.description);
  const personality = m(card.personality);
  const fields: { label: string; text: string; mode: 'active' }[] = [];
  const addField = (label: string, text: string) => {
    if (text.length > 20000) warnings.push(`${label} was shortened to 20,000 characters.`);
    fields.push({ label, text: cut(text, 20000), mode: 'active' });
  };
  if (description.length > 4000) addField('Description', description);
  if (personality.length > 2000) addField('Personality', personality);
  const examples = m(card.exampleMessages.replace(/<START>/gi, '---'));
  if (examples) addField('Dialogue examples', `Style reference, not events of this story.\n\n${examples}`);
  const instructions = [card.systemPrompt, card.postHistory, card.note].map(m).filter(Boolean).join('\n\n');
  if (instructions) codex.push({ title: 'Card instructions', content: cut(instructions, 20000), category: 'rule', pinned: true });
  if (instructions.length > 20000) warnings.push('The card’s system prompt and notes were shortened to 20,000 characters. The rest was left out.');
  const lore = card.book.map((e) => ({ ...e, content: m(e.content) }));
  lore.forEach((e, i) => {
    codex.push({
      title: cut(m(e.title) || `Entry ${i + 1}`, 200), content: cut(e.content, 20000), category: 'lore', pinned: e.constant,
      ...(e.constant ? {} : { keywords: cleanKeys(e.keys.map(m)) }),
      ...(e.notKeys.length ? { negativeKeywords: cleanKeys(e.notKeys.map(m)) } : {}),
    });
  });
  const long = lore.filter((e) => e.content.length > 20000).length;
  if (long) warnings.push(`${long} lorebook ${long === 1 ? 'entry was' : 'entries were'} shortened to 20,000 characters.`);
  if (codex.length > 500) {
    warnings.push(`${codex.length - 500} lorebook entries beyond the limit of 500 were left out.`);
    codex.length = 500;
  }
  const out = [...card.leftOut.values()].reduce((n, x) => n + x, 0);
  if (out) warnings.push(`${out} lorebook ${out === 1 ? 'entry was' : 'entries were'} left out: ${[...card.leftOut].map(([why, n]) => `${n} ${why}`).join(', ')}.`);
  if (card.patterns.length) warnings.push(`Regular expressions do not work as trigger words here, so these were left out: ${listed(card.patterns, 3)}. Their entries keep their other trigger words.`);
  if (card.unused.length) warnings.push(`SillyNexus does not use these parts of the card: ${card.unused.join('; ')}.`);

  const greetings = [card.firstMessage, ...card.alternateGreetings].map(m).filter(Boolean).slice(0, 20);
  if (card.alternateGreetings.length + 1 > 20) warnings.push('Only the first 20 greetings were imported.');
  if (greetings.some((g) => g.length > 100000)) warnings.push('A greeting was shortened to 100,000 characters.');
  const premise = m(card.scenario) || `A story with ${name}.`;
  const leftover = [name, description, personality, examples, premise, ...greetings, ...codex.map((c) => c.content)].join('\n').match(/\{\{(?!user\}\})[^{}]{1,300}\}\}/g);
  if (leftover) warnings.push(`Card macros SillyNexus does not run were kept as text: ${[...new Set(leftover)].slice(0, 5).map((x) => (x.length > 40 ? `${x.slice(0, 36)}…}}` : x)).join(', ')}.`);

  const story: Rec = {
    title: cut(name, 200),
    premise: cut(premise, 20000),
    cast: [{
      name, role: 'Main character',
      ...(personality && personality.length <= 2000 ? { personality } : {}),
      ...(description && description.length <= 4000 ? { notes: description } : {}),
      context: { mode: 'permanent', fields },
      present: true,
      ...(avatar ? { cover: CARD_AVATAR } : {}),
    }],
    ...(avatar ? { cover: CARD_AVATAR } : {}),
    ...(codex.length ? { codex } : {}),
  };
  if (greetings.length === 1) story.opening = cut(greetings[0]!, 100000);
  else if (greetings.length > 1) story.openings = greetings.map((g, i) => ({ title: i === 0 ? 'First message' : `Alternative greeting ${i}`, narration: cut(g, 100000) }));
  if (premise.length > 20000) warnings.push('The scenario was shortened to 20,000 characters.');
  return { doc: { format: 'sillynexus.story', version: 3, story }, warnings };
}
