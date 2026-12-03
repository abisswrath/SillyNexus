/** Test-only sample story and a scripted narrator-only mock transport. Never shipped in the app. */
import type { CodexEntry, Character, Scene, Story } from '../src/core/types.ts';
import { DEFAULT_PROMPTS, defaultPlay } from '../src/core/defaults.ts';
import { authoredOpening, defaultRpg, emptySheet, newCharacter } from '../src/core/factory.ts';
import type { Transport } from '../src/core/runTurn.ts';
import { newId } from '../src/core/ids.ts';

export const DEMO_TITLE = "The Lamplighter's Tide";

export const DEMO_PREMISE =
  "Vesper Quay is a harbor town where the Tide Lantern guides ships home. Tonight it will not kindle, and the tide bell is due soon. You are the lamplighter's new keeper, with a half-finished letter in your coat and not much time.";

export const DEMO_OPENING =
  "Salt wind tugs at your coat as you climb the last step of Vesper Quay. Above you the Tide Lantern hangs cold and dark in its iron cage, and below, the water slaps the pilings in a slow, impatient rhythm. Mara Quill waves a rag at you from the foot of the ladder, soot on her cheek and worry on her face.\n\n\"It will not take the flame,\" she calls. \"Every wick, every oil. Nothing.\"\n\nAcross the pier Oren Vale leans on his ferry pole and pretends not to watch. Far off, Warden Isolde's boots ring on the boards. What do you do?";

export function demoScene(): Scene {
  return { time: 'dusk', scenery: 'harbor' };
}

export function demoCast(): Character[] {
  const sheet = () => emptySheet();
  const you = newCharacter({
    name: 'You',
    role: "The lamplighter's new keeper",
    appearance: 'A borrowed oilskin coat, a half-finished letter in the pocket.',
    isPlayer: true,
    present: true,
    hue: 45,
    sheet: sheet(),
  });
  you.sheet.inventory.push(
    { name: 'Unsigned letter', qty: 1, description: 'Half a page, stops mid-sentence.', equipped: false },
    { name: 'Tinderbox', qty: 1, description: 'Flint, steel and dry tow.', equipped: true },
  );
  you.sheet.skills.push({ name: 'Steady hands', description: 'Fine work under pressure.' });
  return [
    you,
    newCharacter({
      name: 'Mara Quill',
      role: "Lamplighter's apprentice",
      appearance: 'Soot-smudged, quick hands, a lantern-key on a cord.',
      personality: 'Earnest, stubborn, talks faster when afraid.',
      notes: 'Has tried every oil and wick.',
      present: true,
      hue: 28,
      sheet: sheet(),
    }),
    newCharacter({
      name: 'Oren Vale',
      role: 'Ferryman',
      appearance: 'Weathered, patient, a ferry pole worn smooth.',
      personality: 'Dry humor, notices more than he says.',
      notes: 'Knows what the tide is doing tonight.',
      present: true,
      hue: 200,
      sheet: sheet(),
    }),
    newCharacter({
      name: 'Warden Isolde Brack',
      role: 'Harbor warden',
      appearance: 'Dark coat, brass whistle, never hurries.',
      personality: 'Formal, fair, suspicious of surprises.',
      notes: 'Arrives soon; will want an explanation.',
      present: false,
      hue: 350,
      sheet: sheet(),
    }),
  ];
}

function codexEntry(slug: string, title: string, category: CodexEntry['category'], description: string, content: string, writable = true): CodexEntry {
  return { id: newId('x'), slug, title, description, content, category, writable, origin: 'author', pinned: false, revealed: false };
}

export function demoCodex(): CodexEntry[] {
  return [
    codexEntry(
      'tide-lantern',
      'The Tide Lantern',
      'lore',
      'The harbor beacon of Vesper Quay.',
      'An iron-caged lantern older than the town charter. Its flame is said to answer the tide rather than the oil: it burns only while the sea is willing. Keepers log every kindling in a ledger kept beneath the bell tower.',
    ),
    codexEntry(
      'vesper-quay',
      'Vesper Quay',
      'location',
      'Harbor town of pilings, fog and ferries.',
      'A crescent of stone piers and timber walks. The tide bell tower stands at the north end; the ferry landing at the south. Ships navigate the shoals by the lantern alone.',
    ),
    codexEntry(
      'unsigned-letter',
      'The unsigned letter',
      'item',
      'The half-finished letter in your coat.',
      'Careful handwriting, unsigned. The one legible instruction reads: "Light nothing until the bell has rung." It stops mid-sentence after the words "because the tide remembers".',
      false,
    ),
  ];
}

export function createSampleStory(withOpening = true): Story {
  const now = Date.now();
  const story: Story = {
    id: newId('s'),
    title: DEMO_TITLE,
    engine: 'api',
    premise: DEMO_PREMISE,
    prompts: { ...DEFAULT_PROMPTS },
    scene: demoScene(),
    cast: demoCast(),
    turns: [],
    codex: demoCodex(),
    rpg: defaultRpg(false),
    chapters: [],
    play: defaultPlay(false),
    backgrounds: [],
    foregrounds: [],
    createdAt: now,
    updatedAt: now,
  };
  if (withOpening) story.turns.push(authoredOpening(DEMO_OPENING, now));
  return story;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

type Kind = 'look' | 'mara' | 'oren' | 'warden' | 'lantern' | 'letter' | 'wait' | 'leave' | 'default';

const KEYWORDS: Array<[Kind, RegExp]> = [
  ['letter', /\b(letter|read|paper|note)\b/i],
  ['lantern', /\b(lantern|flame|wick|oil|light|kindle)\b/i],
  ['mara', /\b(mara|apprentice)\b/i],
  ['oren', /\b(oren|ferry|ferryman)\b/i],
  ['warden', /\b(isolde|warden|bell)\b/i],
  ['wait', /\b(wait|listen|patience|watch)\b/i],
  ['leave', /\b(leave|walk away|go|run|flee)\b/i],
  ['look', /\b(look|examine|inspect|search|see)\b/i],
];

const VARIANTS: Record<Kind, string[]> = {
  look: [
    'You study the quay. The pilings are slick, the ropes are taut, and the iron cage of the lantern is cold to the touch. Nothing looks broken, which is somehow worse. Mara watches you the way a student watches a teacher who has not yet spoken.',
    'You take your time. A thin line of green salt crusts the lantern\'s lower hinge, and the glass is clean. Whatever is wrong is not the obvious thing.',
  ],
  mara: [
    'Mara wipes her hands on her apron. "I tried the amber oil, then the pale oil, then a new wick, then another. The flame takes for a breath and then it simply lets go." She lowers her voice. "I think it is not the lantern."',
    '"I am not afraid," Mara says, a little too quickly. Her key swings against her chest. "I just want to be right before the bell."',
  ],
  oren: [
    'Oren does not look up from his pole. "Tide turns early tonight," he says. "Ships will come in blind if that light stays dark. I would not be standing here talking if I were you." A corner of his mouth lifts. It is not quite a smile.',
    'You cross the boards to the ferryman. "I carry people," Oren murmurs, "not secrets. But I will tell you the water has been wrong since noon."',
  ],
  warden: [
    'Far down the quay a brass whistle sounds, two short notes. Warden Isolde is closer than you hoped. Mara stiffens. "She will ask for the log," she whispers. "I have not written tonight\'s page."',
    'The tide bell tower stands over the harbor like a held breath. Somewhere beneath it, the Warden\'s steady footsteps keep time with your heartbeat.',
  ],
  lantern: [
    'You lift the glass and set a flame to the wick. It blooms, bright and amber, and for a moment the whole quay leans toward it. Then it gutters, thins to blue, and goes out. A faint smell of cold iron lingers.',
    'Your fingers find a seam in the lantern\'s base you did not notice before, a small brass plate scratched with a mark you almost recognize. Mara leans in. "That was not there yesterday," she breathes.',
  ],
  letter: [
    'You unfold the letter. The ink is smudged at the edges, but one line is clear: "Light nothing until the bell has rung." You glance at the dark lantern, then at Mara, who is pretending not to read over your shoulder.',
    'The letter is half a page of careful handwriting that stops mid-sentence. Whoever wrote it meant to say more, and meant for you alone to read it.',
  ],
  wait: [
    'You stand still and let the harbor speak. Water against stone, rigging ticking in the wind, a gull complaining somewhere in the dark. Under it all, the slow pulse of the tide, pulling the minutes along.',
    'You wait. Mara fidgets, Oren studies the horizon, and the quay holds its breath with you. The lantern stays dark, patient as a closed eye.',
  ],
  leave: [
    'You turn from the lantern and walk along the quay. The boards creak under you, and no one calls you back, though you feel Mara\'s gaze on your shoulders until the fog takes the lamplight.',
    'You step toward the edge of the pier. Below, the water is black glass. Behind you, the unlit lantern makes the whole town feel unfinished.',
  ],
  default: [
    'You commit to the idea and the quay answers. Mara watches, Oren shifts his weight, and the harbor goes on breathing. Something small changes, though it is too soon to tell what.',
    'The moment bends around your choice. The wind tastes of salt and iron, and the dark lantern above seems, just slightly, to be listening.',
  ],
};

export interface DemoResult {
  narration: string;
  scenePatch: Partial<Scene>;
}

export function demoNarrate(input: string, turnIndex: number): DemoResult {
  const text = input.trim();
  let kind: Kind = 'default';
  for (const [k, re] of KEYWORDS) {
    if (re.test(text)) {
      kind = k;
      break;
    }
  }
  const pool = VARIANTS[kind];
  const pick = fnv1a(`${text.toLowerCase()}|${turnIndex}`) % pool.length;
  let narration = pool[pick] as string;
  const patch: Partial<Scene> = {};
  if (kind === 'wait') patch.time = 'night';
  if (kind === 'warden') patch.time = 'night';
  const guidance = [...text.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
  if (guidance.length > 0) {
    narration += '\n\n(Scripted transport ignores bracketed guidance.)';
  }
  return { narration, scenePatch: patch };
}

/** A local narrator-only transport: always one plain narration, never tool calls. */
export function makeScriptedTransport(input: string, turnIndex: number): Transport {
  return async (body) => ({
    ok: true,
    content: demoNarrate(input, turnIndex).narration,
    reasoning: null,
    usage: null,
    providerExtras: {},
    requestId: null,
    model: 'demo-narrator',
    finishReason: 'stop',
    request: { url: 'demo://local', body: JSON.stringify(body) },
  });
}