// SillyTavern-style character cards (V1, V2 `chara_card_v2`, V3 `chara_card_v3`), as JSON or inside a PNG.
// A card becomes an ordinary `sillynexus.story` v2 document, so it goes through the same schema and checks as a package.
import { cleanKeys } from './lore.ts';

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
  creatorNotes: string;
  book: CardBookEntry[];
  skippedBook: number;
}

/** A parsed card, or null when the JSON is not a character card. */
export function parseCard(data: unknown): CharacterCard | null {
  if (!isRec(data) || data.format !== undefined) return null;
  const spec = data.spec === 'chara_card_v3' ? 'v3' : data.spec === 'chara_card_v2' ? 'v2' : null;
  const d = spec && isRec(data.data) ? data.data : spec ? null : data;
  if (!d || !str(d.name).trim()) return null;
  // A V1 card is a flat object: require the fields that make it recognisably one.
  if (!spec && !('first_mes' in d && ('description' in d || 'personality' in d))) return null;
  const book: CardBookEntry[] = [];
  let skippedBook = 0;
  const rawBook = isRec(d.character_book) && Array.isArray(d.character_book.entries) ? d.character_book.entries : [];
  rawBook.forEach((e, i) => {
    if (!isRec(e)) return;
    const content = str(e.content).trim();
    const constant = e.constant === true;
    const keys = cleanKeys(Array.isArray(e.keys) ? e.keys : []);
    if (e.enabled === false || !content || e.use_regex === true || (!constant && !keys.length)) { skippedBook += 1; return; }
    const title = (str(e.comment) || str(e.name) || keys[0] || `Entry ${i + 1}`).trim();
    book.push({ keys, content, title, constant });
  });
  return {
    spec: spec ?? 'v1',
    name: str(d.name).trim(),
    description: str(d.description),
    personality: str(d.personality),
    scenario: str(d.scenario),
    firstMessage: str(d.first_mes),
    alternateGreetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings.filter((g): g is string => typeof g === 'string' && !!g.trim()) : [],
    exampleMessages: str(d.mes_example),
    systemPrompt: str(d.system_prompt),
    postHistory: str(d.post_history_instructions),
    creatorNotes: str(d.creator_notes),
    book,
    skippedBook,
  };
}

/** Card macros: {{char}} / <BOT> become the name, {{user}} / <USER> the second-person "you". */
function macros(text: string, name: string): string {
  return text
    .replace(/\{\{\s*original\s*\}\}/gi, '')
    .replace(/\{\{\s*char\s*\}\}|<bot>/gi, () => name)
    .replace(/\{\{\s*user\s*\}\}|<user>/gi, 'you')
    .replace(/\r\n?/g, '\n')
    .trim();
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

interface CodexDoc { title: string; content: string; category: string; pinned: boolean; keys?: string[] }

/**
 * The story document for a card. `avatar` says whether the card's picture is available at CARD_AVATAR.
 * Text that does not fit a field moves to a pinned codex entry rather than being cut.
 */
export function cardToStoryDocument(card: CharacterCard, avatar: boolean): { doc: Rec; warnings: string[] } {
  const name = cut(card.name, 120);
  const m = (s: string) => macros(s, name);
  const warnings: string[] = [];
  const codex: CodexDoc[] = [];
  const description = m(card.description);
  const personality = m(card.personality);
  let notes = description;
  let traits = personality;
  if (description.length > 4000) {
    codex.push({ title: name, content: cut(description, 20000), category: 'character', pinned: true });
    notes = `The full description of ${name} is the pinned codex entry “${name}”.`;
  }
  if (personality.length > 2000) {
    codex.push({ title: `${name}: personality`, content: cut(personality, 20000), category: 'character', pinned: true });
    traits = `See the pinned codex entry “${name}: personality”.`;
  }
  const examples = m(card.exampleMessages.replace(/<START>/gi, '---'));
  if (examples) {
    codex.push({
      title: `How ${name} speaks`, category: 'character', pinned: true,
      content: cut(`Example exchanges showing ${name}'s voice and manner. They are a style reference, not events of this story.\n\n${examples}`, 20000),
    });
  }
  const instructions = [m(card.systemPrompt), m(card.postHistory)].filter(Boolean).join('\n\n');
  if (instructions) codex.push({ title: 'Card instructions', content: cut(instructions, 20000), category: 'rule', pinned: true });
  card.book.forEach((e, i) => {
    const title = m(e.title).trim() || `Entry ${i + 1}`;
    codex.push({ title: cut(title, 200), content: cut(m(e.content), 20000), category: 'lore', pinned: e.constant, ...(e.constant ? {} : { keywords: e.keys }) });
  });
  if (codex.length > 500) {
    warnings.push(`${codex.length - 500} lorebook entries beyond the limit of 500 were left out.`);
    codex.length = 500;
  }
  if (card.skippedBook) warnings.push(`${card.skippedBook} lorebook ${card.skippedBook === 1 ? 'entry was' : 'entries were'} left out (disabled, empty, regular-expression keys, or no keys).`);
  if (card.creatorNotes.trim()) warnings.push('The card’s creator notes are for readers, not the narrator, and were not imported.');

  const greetings = [card.firstMessage, ...card.alternateGreetings].map(m).filter(Boolean).slice(0, 20);
  if (card.alternateGreetings.length + 1 > 20) warnings.push('Only the first 20 greetings were imported.');
  const leftover = [name, ...greetings, ...codex.map((c) => c.content)].join('\n').match(/\{\{[^{}]{1,40}\}\}/g);
  if (leftover) warnings.push(`Card macros SillyNexus does not run were kept as text: ${[...new Set(leftover)].slice(0, 5).join(', ')}.`);

  const premise = m(card.scenario) || `A story with ${name}.`;
  const story: Rec = {
    title: cut(name, 200),
    premise: cut(premise, 20000),
    cast: [{
      name, role: 'Main character',
      ...(traits ? { personality: cut(traits, 2000) } : {}),
      ...(notes ? { notes: cut(notes, 4000) } : {}),
      present: true,
      ...(avatar ? { cover: CARD_AVATAR } : {}),
    }],
    ...(avatar ? { cover: CARD_AVATAR } : {}),
    ...(codex.length ? { codex } : {}),
  };
  if (greetings.length === 1) story.opening = cut(greetings[0]!, 100000);
  else if (greetings.length > 1) story.openings = greetings.map((g, i) => ({ title: i === 0 ? 'First message' : `Alternative greeting ${i}`, narration: cut(g, 100000) }));
  if (premise.length > 20000) warnings.push('The scenario was shortened to 20,000 characters.');
  return { doc: { format: 'sillynexus.story', version: 2, story }, warnings };
}
