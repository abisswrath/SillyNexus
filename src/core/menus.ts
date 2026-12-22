/**
 * Game-style menu templates (17 built-in + 4 tones + up to 20 user custom templates).
 * Pure logic: header parsing, synonym resolution, block parsing, streaming partial filter,
 * validation, and prompt template rendering.
 */
import { fold, parseCells, parseLine, rarityColor, squash, type LineShape, type MenuIconId } from './lines.ts';

export const BUILTIN_MENU_IDS = [
  'attack', 'defense', 'enemy', 'skill', 'effect', 'status', 'stats', 'levelup',
  'item', 'loot', 'inventory', 'shop', 'quest', 'place', 'notice', 'message', 'generic',
] as const;

export type BuiltinMenuId = (typeof BUILTIN_MENU_IDS)[number];

export const MENU_TONES = ['corrupted', 'holy', 'danger', 'quiet'] as const;
export type MenuTone = (typeof MENU_TONES)[number];

export const CUSTOM_MENU_ICONS: readonly MenuIconId[] = [
  'sword', 'shield', 'skull', 'spark', 'ghost', 'person', 'bars', 'up',
  'gem', 'chest', 'bag', 'coin', 'scroll', 'pin', 'star', 'envelope', 'page',
  'heart', 'drop', 'bolt', 'boot', 'brain', 'eye', 'talk', 'clover', 'target',
  'clock', 'flame', 'gift', 'alert', 'lock', 'potion',
];

export const CUSTOM_MENU_COLORS = {
  red: '#ff9a86',
  pink: '#ff8fa8',
  orange: '#f2b872',
  gold: '#ffd77a',
  green: '#86d6a8',
  teal: '#8fe3cf',
  blue: '#93c5ff',
  violet: '#c4a6ff',
  magenta: '#e69bf5',
  grey: '#c9bddc',
} as const;
export type MenuColorId = keyof typeof CUSTOM_MENU_COLORS;

export interface CustomMenuTemplate {
  name: string;
  use: string;
  base: BuiltinMenuId;
  icon: MenuIconId;
  color: MenuColorId;
}

export interface MenuSettings {
  enabled: boolean;
  off?: BuiltinMenuId[];
  uses?: Partial<Record<BuiltinMenuId, string>>;
  custom?: CustomMenuTemplate[];
}

export interface BuiltinMenuSpec {
  id: BuiltinMenuId;
  label: string;
  icon: MenuIconId;
  color: string;
  defaultUse: string;
  sample: string;
}

export const MAX_CUSTOM_TEMPLATES = 20;
export const MAX_TEMPLATE_USE_CHARS = 120;

export const BUILTIN_MENUS: readonly BuiltinMenuSpec[] = [
  { id: 'attack', label: 'Attack', icon: 'sword', color: '#ff7462', defaultUse: 'a strike or offensive skill (A -> B, damage, HP change, effect)', sample: '> [attack] Quick Slash\n> Bruna -> Bandit Captain\n> Damage: 18 fire\n> HP 64/80 => 46/80\n> Effect: bleeding, 2 turns' },
  { id: 'defense', label: 'Defense', icon: 'shield', color: '#6bbcff', defaultUse: 'a block, dodge or resistance (A -> B, what it stopped, cost)', sample: '> [defense] Frost Wall\n> Bandit Captain -> Bruna\n> Blocked 22/30\n> MP 40/60 => 28/60\n> Shield: cracked' },
  { id: 'enemy', label: 'Enemy', icon: 'skull', color: '#ff5f85', defaultUse: 'a foe seen or analysed (level, HP, traits)', sample: '> [enemy] Hollow Warden\n> Level 14\n> HP 210/260\n> Weak: light\n> Resists: slashes\n> It has no eyes, yet turns toward your voice.' },
  { id: 'skill', label: 'Skill', icon: 'spark', color: '#c496ff', defaultUse: 'a skill learned, used or explained (rank, cost)', sample: '> [skill] Ash Step\n> Rank: D => C\n> Cost: 12 MP\n> Cooldown: 3 turns\n> You scatter into smoke and reappear ten paces away.' },
  { id: 'effect', label: 'Effect', icon: 'ghost', color: '#ed82f8', defaultUse: 'a poison, curse or blessing (what it does, how it ends)', sample: '> [effect] Fen Venom\n> HP -4 per turn\n> Agility 12 => 9\n> Ends: with an antidote' },
  { id: 'status', label: 'Status', icon: 'person', color: '#58d4ff', defaultUse: 'how someone is now (bars, conditions)', sample: '> [status] Bruna\n> Level 12\n> HP 46/80\n> MP 28/60\n> Stamina 31/50\n> XP 340/500\n> Status: poisoned' },
  { id: 'stats', label: 'Stats', icon: 'bars', color: '#9a9cff', defaultUse: 'several values that change together', sample: '> [stats] Equip: Guard Armor\n> Max HP 1977 => 2372\n> Max MP 388 => 310\n> Attack 128 => 134\n> Agility 103 => 77\n> Critical 5%' },
  { id: 'levelup', label: 'Level up', icon: 'up', color: '#ffd55e', defaultUse: 'a level or rank gained (points, unlocks)', sample: '> [levelup] Level 13\n> Level 12 => 13\n> Unspent points 0 => 3\n> Max HP 80 => 92\n> Unlocks: Second Wind' },
  { id: 'item', label: 'Item', icon: 'gem', color: '#7ce5d0', defaultUse: 'one object in detail (rarity, effect)', sample: '> [item] Ash Dagger\n> Rarity: Rare\n> Damage: 14-18\n> Burns on contact, but only when held by a liar.' },
  { id: 'loot', label: 'Loot', icon: 'chest', color: '#f6be62', defaultUse: 'objects or money gained or lost', sample: '> [loot] Captain\'s Spoils\n> [Rare] Ash Dagger x1\n> [Common] Minor Potion x3\n> Rusted Key x1 - fits nothing here\n> Gold 340 => 415' },
  { id: 'inventory', label: 'Inventory', icon: 'bag', color: '#dbc292', defaultUse: 'what someone carries or wears', sample: '> [inventory] Pack\n> Equipped:\n> [Rare] Ash Dagger x1\n> Guard Armor x1\n> Carried:\n> Minor Potion x3\n> Rope x1\n> Rations x4' },
  { id: 'shop', label: 'Shop', icon: 'coin', color: '#f5ad4e', defaultUse: 'goods with prices', sample: '> [shop] Mira\'s Forge\n> [Common] Short Sword x2 - 45 gold\n> [Uncommon] Oak Shield x1 - 120 gold\n> [Epic] Pocket Anvil x1 - 900 gold - weighs like a feather\n> Your gold: 415' },
  { id: 'quest', label: 'Quest', icon: 'scroll', color: '#8ce076', defaultUse: 'a task (goals, reward, limit)', sample: '> [quest] The Sealed Mine\n> - [x] Speak with the foreman\n> - [ ] Find the second entrance\n> - [ ] Return before dawn\n> Reward: 200 gold\n> Limit: until sunrise' },
  { id: 'place', label: 'Place', icon: 'pin', color: '#56dfb0', defaultUse: 'an area (danger, features)', sample: '> [place] Flooded Gallery\n> Danger: high\n> Exits: 2\n> Water reaches the knees, and someone left a lantern burning.' },
  { id: 'notice', label: 'Notice', icon: 'star', color: '#f2d888', defaultUse: 'a System message', sample: '> [notice] Sealed Zone\n> No one may leave until dawn.' },
  { id: 'message', label: 'Message', icon: 'envelope', color: '#86c6ff', defaultUse: 'a letter, note, sign or phone text', sample: '> [message] Mira\n> Date: last night\n> Don\'t come to the forge tonight.\n> Someone has been asking for you.' },
  { id: 'generic', label: 'Generic', icon: 'page', color: '#bab2cf', defaultUse: 'anything else', sample: '> [generic] Elevator Log\n> Floor -3: no access\n> Floor -4: does not exist\n> Last stop: floor -4' },
];

export const BUILTIN_MENU_MAP = new Map<BuiltinMenuId, BuiltinMenuSpec>(BUILTIN_MENUS.map((m) => [m.id, m]));

export const MENU_ALIASES: Record<BuiltinMenuId, readonly string[]> = {
  attack: ['combat', 'strike', 'hit', 'damage', 'ataque', 'golpe', 'dano'],
  defense: ['defence', 'block', 'dodge', 'parry', 'guard', 'resist', 'defensa', 'bloqueo', 'esquiva'],
  enemy: ['monster', 'boss', 'foe', 'creature', 'enemigo', 'monstruo', 'jefe', 'criatura'],
  skill: ['ability', 'spell', 'technique', 'power', 'habilidad', 'hechizo', 'tecnica', 'poder'],
  effect: ['buff', 'debuff', 'curse', 'poison', 'blessing', 'condition', 'efecto', 'maldicion', 'veneno', 'bendicion'],
  status: ['state', 'sheet', 'character', 'profile', 'estado', 'ficha', 'personaje', 'perfil'],
  stats: ['stat', 'attributes', 'statchange', 'equipmentchange', 'estadisticas', 'atributos'],
  levelup: ['level', 'lvlup', 'rankup', 'promotion', 'subidadenivel', 'nivel', 'ascenso'],
  item: ['object', 'weapon', 'armor', 'armour', 'artifact', 'gear', 'objeto', 'arma', 'armadura', 'artefacto'],
  loot: ['reward', 'rewards', 'drop', 'treasure', 'gold', 'botin', 'recompensa', 'recompensas', 'tesoro'],
  inventory: ['bag', 'backpack', 'equipment', 'inventario', 'mochila', 'equipo'],
  shop: ['store', 'market', 'merchant', 'trade', 'tienda', 'mercado', 'mercader'],
  quest: ['mission', 'objective', 'objectives', 'task', 'contract', 'mision', 'objetivo', 'encargo'],
  place: ['location', 'area', 'room', 'zone', 'dungeon', 'lugar', 'zona', 'sala', 'mazmorra'],
  notice: ['system', 'alert', 'warning', 'announcement', 'aviso', 'sistema', 'alerta', 'anuncio'],
  message: ['letter', 'note', 'text', 'sms', 'sign', 'mail', 'chat', 'mensaje', 'carta', 'nota', 'cartel', 'correo'],
  generic: ['other', 'misc', 'info', 'menu', 'log', 'generico', 'otro', 'registro'],
};

const BY_NAME = new Map<string, BuiltinMenuId>(BUILTIN_MENU_IDS.map((n) => [n, n]));
for (const [id, list] of Object.entries(MENU_ALIASES) as Array<[BuiltinMenuId, readonly string[]]>) {
  for (const alias of list) BY_NAME.set(alias, id);
}

const TONE_SET = new Set<string>(MENU_TONES);

export function defaultMenusSettings(enabled = true): MenuSettings {
  return { enabled };
}

/** Validates a user custom template name (MEN-30). Returns null if valid or exact error text. */
export function validateCustomTemplateName(
  rawName: string,
  existing: readonly CustomMenuTemplate[] = [],
  ignoreName?: string,
): string | null {
  const n = rawName.trim().toLowerCase();
  if (!/^[a-z0-9-]{2,20}$/.test(n)) return 'Use one word: letters a–z, numbers or hyphens.';
  const sq = squash(n);
  if (BY_NAME.has(sq) || TONE_SET.has(n)) return 'That name is already in use.';
  const ignore = ignoreName ? squash(ignoreName) : null;
  if (existing.some((c) => squash(c.name) === sq && squash(c.name) !== ignore)) return 'That name is already in use.';
  return null;
}

export interface ParsedMenuHeader {
  template: string;
  base: BuiltinMenuId;
  tone: MenuTone | '';
  tag: string;
  title: string;
  unknown?: boolean;
  custom?: CustomMenuTemplate;
}

function customLookup(custom?: readonly CustomMenuTemplate[]): Map<string, CustomMenuTemplate> {
  const m = new Map<string, CustomMenuTemplate>();
  for (const c of custom ?? []) m.set(squash(c.name), c);
  return m;
}

/** "[attack] Quick Slash" -> template, tone, tag, title (MEN-1..4). */
export function parseMenuHeader(raw: string, custom?: readonly CustomMenuTemplate[]): ParsedMenuHeader | null {
  const line = raw.trim().replace(/^\*\*(.+)\*\*$/u, '$1');
  const m = /^(?:\*\*)?\[([^\]]{1,40})\](?:\*\*)?\s*(.*)$/u.exec(line);
  if (!m) return null;
  const cmap = customLookup(custom);
  const find = (s: string): { id: string; base: BuiltinMenuId; custom?: CustomMenuTemplate } | null => {
    const sq = squash(s);
    const c = cmap.get(sq);
    if (c) return { id: c.name, base: c.base, custom: c };
    const b = BY_NAME.get(sq);
    return b ? { id: b, base: b } : null;
  };
  const title = m[2]!.replace(/\*\*/g, '').trim();
  const inner = m[1]!.trim();
  if (/^[xX✓✔]?$/.test(inner)) return null;
  const whole = find(inner);
  if (whole) return { template: whole.id, base: whole.base, tone: '', tag: '', title, ...(whole.custom ? { custom: whole.custom } : {}) };
  const parts = inner.split(/\s+/);
  const last = fold(parts.at(-1) ?? '');
  if (TONE_SET.has(last)) {
    const tone = last as MenuTone;
    const head = parts.slice(0, -1).join(' ');
    const known = head ? find(head) : (tone === 'danger' ? { id: 'notice', base: 'notice' as BuiltinMenuId } : { id: 'generic', base: 'generic' as BuiltinMenuId });
    if (known) return { template: known.id, base: known.base, tone, tag: '', title, ...(known.custom ? { custom: known.custom } : {}) };
    return { template: 'generic', base: 'generic', tone, tag: head, title };
  }
  const first = find(parts[0]!);
  if (first && parts.length > 1) {
    return { template: first.id, base: first.base, tone: '', tag: parts.slice(1).join(' '), title, ...(first.custom ? { custom: first.custom } : {}) };
  }
  return { template: 'generic', base: 'generic', tone: '', tag: title ? inner : '', title: title || inner, unknown: true };
}

/** MEN-6: True when a line outside `>` is a known `[template] Title` header. */
export function isKnownBracketHeader(line: string, custom?: readonly CustomMenuTemplate[]): boolean {
  const h = parseMenuHeader(line, custom);
  return !!h && !h.unknown;
}

const ENVELOPE = /^(from|to|date|subject|sent|de|para|fecha|asunto|enviado|hora|firmado|signed)$/;
const LEVEL = /^(nivel|level|lv|rango|rank|grado|grade)$/;

export interface ParsedMenu {
  template: string;
  base: BuiltinMenuId;
  icon: MenuIconId;
  color: string;
  label: string;
  tone: MenuTone | '';
  title: string;
  tag: string;
  named: boolean;
  pills: string[];
  rarityColor?: string;
  rows: LineShape[];
}

const DATA: ReadonlySet<LineShape['kind']> = new Set(['gauge', 'change', 'textChange', 'between', 'gain', 'key', 'stat', 'cells', 'item']);

/** Templates list their values with semicolons and narrators often copy that in one line. Two values or more are rows, not a sentence. */
function splitValues(line: string, base: BuiltinMenuId): string[] {
  const parts = line.split(/;\s+(?![^()]*\))/).map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 && parts.filter((p) => DATA.has(parseCells(p, base).kind)).length > 1 ? parts : [line];
}

const COUNTED = /^(.{1,80}?\s[x×]\s?\d{1,6})(?:\s+\(([^()]{1,60})\))?$/u;
/** "Fang x5 · Pelt x2 (worn)" lists several items: one row each. */
function splitItems(line: string): string[] {
  const items = line.split(/\s+·\s+|,\s+/).map((p) => COUNTED.exec(p.trim()));
  return items.length > 1 && items.every((m) => m) ? items.map((m) => (m![2] ? `${m![1]} - ${m![2]}` : m![1]!)) : [line];
}

/** Parses a complete `>` menu block into card metadata and structured rows (MEN-1..10). */
export function parseMenuBlock(text: string, custom?: readonly CustomMenuTemplate[]): ParsedMenu | null {
  const lines = text.split('\n').map((l) => l.replace(/^\s*>\s?/, '').replace(/\s+$/, ''));
  while (lines.length && !lines[0]!.trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  if (!lines.length) return null;

  const h = parseMenuHeader(lines[0]!, custom);
  let template = 'generic';
  let base: BuiltinMenuId = 'generic';
  let customSpec: CustomMenuTemplate | undefined;
  let tone: MenuTone | '' = '';
  let title = '';
  let tag = '';
  let named = false;

  const firstShape = parseLine(lines[0]!);
  if (h && !(h.unknown && firstShape.kind === 'item' && (firstShape.qty !== null || !!firstShape.note))) {
    template = h.template;
    base = h.base;
    customSpec = h.custom;
    tone = h.tone;
    title = h.title;
    tag = h.tag;
    named = !h.unknown;
    lines.shift();
    // The whole card written on its header line: the first part is the title and the rest are its values.
    const [head, ...values] = splitValues(title, base);
    if (named && values.length && !lines.some((l) => l.trim())) {
      title = head!;
      lines.splice(0, lines.length, ...values);
    }
  } else {
    if (
      firstShape.kind === 'head'
      || (firstShape.kind === 'text' && lines.length > 1 && !lines[1]!.trim())
      || (firstShape.kind === 'text' && lines.length > 1 && !/[.!?…]$/.test(lines[0]!.trim()) && !['text', 'gap'].includes(parseLine(lines[1]!).kind))
    ) {
      title = firstShape.text;
      lines.shift();
    }
  }

  if (base !== 'message') lines.splice(0, lines.length, ...lines.flatMap((l) => splitValues(l, base)));
  if (base === 'loot' || base === 'inventory') lines.splice(0, lines.length, ...lines.flatMap(splitItems));
  let rows: LineShape[] = lines.map((l) => parseCells(l, base));
  if (base === 'message') {
    let top = true;
    rows = rows.map((r, i) => {
      if (r.kind === 'gap' || r.kind === 'check' || r.kind === 'list') return r;
      if (top && r.kind === 'key' && ENVELOPE.test(fold(r.label))) return r;
      top = false;
      const rawLine = lines[i]!.trim();
      const plain = rawLine.replace(/\*\*|__/g, '');
      return { kind: 'text', text: plain, ...(rawLine !== plain ? { rawText: rawLine } : {}) };
    });
  }

  // Bold-only lines are section headings after a gap and bold rows elsewhere (matches SN-023).
  rows = rows.map((x, i) =>
    x.kind === 'head'
      ? (x.bold && rows[i - 1]?.kind !== 'gap' ? { kind: 'text', bold: true, text: x.text } : { kind: 'head', text: x.text })
      : x,
  );

  // Short non-sentence text after a gap and right before data is a section heading (GRA-11).
  for (let i = 1; i < rows.length - 1; i++) {
    const r = rows[i]!;
    if (
      r.kind === 'text'
      && rows[i - 1]!.kind === 'gap'
      && !['text', 'gap', 'list'].includes(rows[i + 1]!.kind)
      && r.text.length <= 40
      && !/[.!?…]$/.test(r.text)
    ) {
      rows[i] = { kind: 'head', text: r.text };
    }
  }

  while (rows.length && rows[0]!.kind === 'gap') rows.shift();

  const pills: string[] = tag ? [tag] : [];
  if (base === 'enemy' || base === 'status' || base === 'item' || base === 'skill') {
    rows = rows.filter((r) => {
      if ((r.kind === 'stat' || r.kind === 'key') && LEVEL.test(fold(r.label)) && r.value.length < 14) {
        pills.push(`${r.label} ${r.value}`);
        return false;
      }
      return true;
    });
  }
  if (base === 'quest') {
    const checks = rows.filter((r): r is Extract<LineShape, { kind: 'check' }> => r.kind === 'check');
    if (checks.length) pills.push(`${checks.filter((c) => c.done).length}/${checks.length}`);
  }
  let itemRarity: string | undefined;
  if (base === 'item') {
    const rr = rows.find((x): x is Extract<LineShape, { kind: 'key' }> => x.kind === 'key' && /^(rareza|rarity)$/.test(fold(x.label)));
    if (rr) {
      itemRarity = rarityColor(rr.value);
      pills.push(rr.value);
      rows = rows.filter((x) => x !== rr);
    }
  }
  while (rows.length && rows[0]!.kind === 'gap') rows.shift();

  const spec = BUILTIN_MENU_MAP.get(base) ?? BUILTIN_MENU_MAP.get('generic')!;
  return {
    template,
    base,
    icon: customSpec ? customSpec.icon : spec.icon,
    color: customSpec ? CUSTOM_MENU_COLORS[customSpec.color] : spec.color,
    label: customSpec ? customSpec.name : spec.label,
    tone,
    title,
    tag,
    named,
    pills,
    ...(itemRarity ? { rarityColor: itemRarity } : {}),
    rows,
  };
}

/**
 * MEN-14 & MEN-15: Filters a partial (streaming) menu block so an unfinished header `[...`
 * or half-typed short data line never flashes raw syntax. Long prose lines (>48 chars) reveal live.
 */
export function partialMenuText(raw: string): string {
  const at = raw.lastIndexOf('\n');
  const last = raw.slice(at + 1).replace(/^\s*>\s?/, '');
  if (at < 0) {
    if (/^\s*\[[^\]]*$/.test(last) || last.trim().length < 3) return '';
    return raw;
  }
  return last.length > 48 ? raw : raw.slice(0, at);
}

export const MENU_VALUES = 'After A -> B, values refer to B. The right side of => is the final value; +5 is a gain.';

// Short syntax examples, not the full fictional scenes from the template previews.
const MENU_ROWS: Record<BuiltinMenuId, string> = {
  attack: 'A -> B; Damage: 2; HP 8/10 => 6/10; Effect: dazed',
  defense: 'A -> B; Blocked 3/5; MP -2',
  enemy: 'Level 4; HP 8/10; Weak: ice',
  skill: 'Rank: D => C; Cost: 2 MP',
  effect: 'HP -2 per turn; Ends: rest',
  status: 'HP 8/10; Status: tired',
  stats: 'Agility 7 => 9; Critical 5%',
  levelup: 'Level 2 => 3; Unspent points +2; Unlocks: skill',
  item: 'Rarity: Rare; Damage: 4',
  loot: '[Rare] Vial x2; Gold +5',
  inventory: 'Equipped:; Spear x1; Carried:; Vial x2',
  shop: 'Torch x1 - 2 gold',
  quest: '- [ ] pending; - [x] done; Reward: 2 gold; Limit: dawn',
  place: 'Danger: low; Exits: 2',
  notice: 'Short announcement',
  message: 'From: Name; Subject: Title; Body text',
  generic: 'Label: value; Plain text',
};

/** The narrator gets the enabled catalogue. The updater only needs definitions for cards in this passage. */
export function renderMenuTemplates(settings?: MenuSettings, used?: ReadonlySet<string>): string {
  const off = new Set<BuiltinMenuId>((settings?.off ?? []).filter((id) => id !== 'generic'));
  const uses = settings?.uses ?? {};
  const lines: string[] = [];
  const useText = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, MAX_TEMPLATE_USE_CHARS);
  const included = (id: BuiltinMenuId) => !off.has(id) && (!used || used.has(id));
  const builtin = (spec: BuiltinMenuSpec) => {
    // Replace the built-in parenthetical field list with actual rows. Keep authored uses intact.
    const use = uses[spec.id]?.trim() || spec.defaultUse.replace(/ \([^()]+\)$/, '');
    return `${spec.id}: ${useText(use)} | ${MENU_ROWS[spec.id]}`;
  };
  for (const spec of BUILTIN_MENUS) {
    if (spec.id !== 'generic' && included(spec.id)) lines.push(builtin(spec));
  }
  for (const c of (settings?.custom ?? []).slice(0, MAX_CUSTOM_TEMPLATES)) {
    if (used && !used.has(c.name)) continue;
    const use = useText(c.use);
    const rows = included(c.base) ? '' : ` | ${MENU_ROWS[c.base]}`;
    if (c.name && use) lines.push(`${c.name}: ${use} (${c.base} layout)${rows}`);
  }
  if (included('generic')) lines.push(builtin(BUILTIN_MENU_MAP.get('generic')!));
  return lines.join('\n');
}

export function narrationMenus(prompt: string, settings: MenuSettings): string {
  const list = renderMenuTemplates(settings);
  return [
    prompt.replaceAll('{{templates}}', () => list).trim(),
    prompt.includes('{{templates}}') ? '' : `Enabled templates (ID: use):\n${list}`,
    `Start with > [id] Title or > [id tone] Title. Use a listed ID, not its layout. Tones: ${MENU_TONES.join(', ')}.`,
    'After |: examples, not facts. Each semicolon starts a new > line. Write in the story language. No tables or fences. Separate cards with a blank line.',
    MENU_VALUES,
    'Example:',
    '> [generic] Health',
    '> HP 8/10 => 6/10',
  ].filter(Boolean).join('\n');
}

export function passageMenus(settings: MenuSettings | undefined, passage: string): string {
  if (!settings?.enabled) return '';
  const used = new Set<string>();
  for (const line of passage.split('\n')) {
    const header = parseMenuHeader(line.replace(/^\s*>\s?/, ''), settings.custom);
    if (header && !header.unknown) used.add(header.template);
  }
  return used.size ? renderMenuTemplates(settings, used) : '';
}

/** Sanitizes persisted MenuSettings (used by storage.ts and storyImport.ts). */
export function parseMenuSettings(v: unknown): MenuSettings | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const enabled = r.enabled === true;
  const off = Array.isArray(r.off)
    ? [...new Set(r.off.filter((x): x is BuiltinMenuId => typeof x === 'string' && x !== 'generic' && BUILTIN_MENU_MAP.has(x as BuiltinMenuId)))]
    : undefined;
  let uses: Partial<Record<BuiltinMenuId, string>> | undefined;
  if (r.uses && typeof r.uses === 'object' && !Array.isArray(r.uses)) {
    const next: Partial<Record<BuiltinMenuId, string>> = {};
    for (const [k, val] of Object.entries(r.uses as Record<string, unknown>)) {
      if (BUILTIN_MENU_MAP.has(k as BuiltinMenuId) && typeof val === 'string' && val.trim()) {
        next[k as BuiltinMenuId] = val.trim().slice(0, MAX_TEMPLATE_USE_CHARS);
      }
    }
    if (Object.keys(next).length) uses = next;
  }
  let custom: CustomMenuTemplate[] | undefined;
  if (Array.isArray(r.custom)) {
    const list: CustomMenuTemplate[] = [];
    for (const item of r.custom.slice(0, MAX_CUSTOM_TEMPLATES)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      const name = typeof o.name === 'string' ? o.name.trim().toLowerCase() : '';
      if (validateCustomTemplateName(name, list) !== null) continue;
      const use = typeof o.use === 'string' ? o.use.trim().slice(0, MAX_TEMPLATE_USE_CHARS) : '';
      if (!use) continue;
      const base = typeof o.base === 'string' && BUILTIN_MENU_MAP.has(o.base as BuiltinMenuId) ? (o.base as BuiltinMenuId) : 'generic';
      const icon = typeof o.icon === 'string' && CUSTOM_MENU_ICONS.includes(o.icon as MenuIconId) ? (o.icon as MenuIconId) : (BUILTIN_MENU_MAP.get(base)?.icon ?? 'page');
      const color = typeof o.color === 'string' && Object.hasOwn(CUSTOM_MENU_COLORS, o.color) ? (o.color as MenuColorId) : 'violet';
      list.push({ name, use, base, icon, color });
    }
    if (list.length) custom = list;
  }
  return {
    enabled,
    ...(off?.length ? { off } : {}),
    ...(uses ? { uses } : {}),
    ...(custom ? { custom } : {}),
  };
}
