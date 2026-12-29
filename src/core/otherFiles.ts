// Files that are not what the player meant to import: what each one is, and what to do with it.

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

const LOREBOOK = 'This is a SillyTavern lorebook (World Info). SillyNexus imports a lorebook together with its character: in SillyTavern, link it to the character, export that character as PNG or JSON, and import that file.';
const CHAT = 'This is a SillyTavern chat. SillyNexus cannot continue a chat from another app. Import the character card (.png or .json) and write what has happened so far in the premise.';
const CHARACTER = 'This is a SillyNexus character, not a story. Import it in Characters, with Import Package…';
const CHARX = 'This is a .charx character card. SillyNexus reads cards saved as PNG or JSON: export it in one of those formats from the app you use it in.';
export const CARD_IN_CHARACTERS = 'This is a character card. Import it in the Library, with Import stories… There you can also save its character here.';
export const STORY_IN_CHARACTERS = 'This is a story, not a character. Import it in the Library, with Import stories…';

const isChatLine = (v: unknown): boolean =>
  isRec(v) && ('chat_metadata' in v || ('user_name' in v && 'character_name' in v) || ('mes' in v && 'is_user' in v));

function isLorebook(data: Rec): boolean {
  if (data.spec === 'lorebook_v3') return true;
  if (data.format !== undefined || !data.entries || typeof data.entries !== 'object') return false;
  return Object.values(data.entries).every((e) => isRec(e) && typeof e.content === 'string' && (Array.isArray(e.key) || Array.isArray(e.keys)));
}

/** Says what a JSON file without a story is, or null when it is not one we know. */
export function otherJson(data: unknown): string | null {
  if (!isRec(data)) return null;
  if (data.format === 'sillynexus.character') return CHARACTER;
  if (isChatLine(data)) return CHAT;
  return isLorebook(data) ? LOREBOOK : null;
}

/** The same for text that is not one JSON value: a chat has a JSON object on each line. */
export function otherText(text: string): string | null {
  const end = text.indexOf('\n');
  if (end < 0) return null;
  try { return isChatLine(JSON.parse(text.slice(0, end))) ? CHAT : null; } catch { return null; }
}

/** The same for a ZIP without a story.json, from the names of its files. */
export function otherZip(names: readonly string[]): string | null {
  const holds = (file: string) => names.some((n) => n.split('/').pop()?.toLowerCase() === file);
  return holds('card.json') ? CHARX : holds('character.json') ? CHARACTER : null;
}
