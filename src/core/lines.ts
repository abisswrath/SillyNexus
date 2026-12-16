/**
 * Unified line grammar shared by game-style menus, text character sheets,
 * the protagonist panel, and Sheet AI diff parsing.
 */

export const NUM_RE_SRC = String.raw`[+\-−]?[$€£¥]?\d[\d.,]*%?`;
export const UNIT_RE_SRC = String.raw`(?:\s?[\p{L}°€$£¥]{1,10})?`;
const re = (s: string) => new RegExp(s, 'u');

export type LineShape =
  | { kind: 'gap' }
  | { kind: 'head'; text: string; bold?: boolean }
  | { kind: 'check'; done: boolean; text: string }
  | { kind: 'change'; label: string; from: string; to: string; max?: string; diff: string; good: boolean | null; unit?: string; note?: string }
  | { kind: 'gauge'; label: string; value: string; max: string; percent: number; note?: string }
  | { kind: 'textChange'; label: string; from: string; to: string }
  | { kind: 'between'; a: string; b: string }
  | { kind: 'item'; tag: string; name: string; qty: number | null; note: string }
  | { kind: 'gain'; label: string; diff: string; good: boolean | null; note?: string }
  | { kind: 'key'; label: string; value: string; rawValue?: string }
  | { kind: 'stat'; label: string; value: string }
  | { kind: 'list'; text: string; rawText?: string; bullet?: string }
  | { kind: 'text'; text: string; rawText?: string; bold?: boolean }
  | { kind: 'cells'; cells: LineShape[] };

export type MenuIconId =
  | 'sword' | 'shield' | 'skull' | 'spark' | 'ghost' | 'person' | 'bars' | 'up'
  | 'gem' | 'chest' | 'bag' | 'coin' | 'scroll' | 'pin' | 'star' | 'envelope'
  | 'page' | 'heart' | 'drop' | 'bolt' | 'boot' | 'brain' | 'eye' | 'talk'
  | 'clover' | 'target' | 'clock' | 'flame' | 'gift' | 'alert' | 'lock' | 'unlock'
  | 'dot' | 'plus' | 'minus' | 'check' | 'arrow' | 'close' | 'potion';

/** Normalize text for accent-insensitive, case-insensitive comparison. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
}

export function squash(s: string): string {
  return fold(s).replace(/[\s_-]+/g, '');
}

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** "1,977" and "1.977" are thousands; "3,5" and "0.125" are decimals. */
export function toNumber(text: string): number {
  let s = String(text).replace(/[−]/g, '-').replace(/[$€£¥%\s]/g, '').replace(/[.,]+$/, '');
  const seps = s.match(/[.,]/g) ?? [];
  if (seps.length > 1) {
    const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
    const same = new Set(seps).size === 1;
    s = same ? s.replace(/[.,]/g, '') : s.slice(0, last).replace(/[.,]/g, '') + '.' + s.slice(last + 1);
  } else if (seps.length === 1) {
    const at = s.search(/[.,]/);
    const tail = s.length - at - 1;
    const head = s.slice(0, at).replace(/^[+-]/, '');
    s = tail === 3 && head !== '0' ? s.replace(/[.,]/, '') : s.replace(/[.,]/, '.');
  }
  return Number(s);
}

const decimals = (n: number): number => (String(n).split('.')[1] ?? '').length;

export function difference(a: string, b: string): number {
  const x = toNumber(a);
  const y = toNumber(b);
  return Number((y - x).toFixed(Math.max(decimals(x), decimals(y))));
}

export const signed = (d: number): string => (d > 0 ? `+${d}` : d < 0 ? `−${Math.abs(d)}` : '0');

const INVERTED = /\b(corrupcion|corruption|deuda|debt|hambre|hunger|sed|thirst|fatiga|fatigue|cansancio|estres|stress|infeccion|infection|veneno|poison|radiacion|radiation|maldicion|curse|locura|insanity|busqueda|wanted|sospecha|suspicion|dolor|pain|peligro|danger)\b/;
const DATED = /^(fecha|dia|date|day|hora|time|odds|probabilidad|ratio)$/;
export const upIsBad = (label: string): boolean => INVERTED.test(fold(label));

const ARROW = '(?:=>|⇒|→|➜)';
const R = {
  colonHead: /^([^:]{1,40}):$/u,
  mdHead: /^#{1,6}\s+(.+?)\s*#*$/u,
  boldLine: /^\*\*([^*]+)\*\*:?$/u,
  check: /^(?:[-*•+]\s*)?\[([ xX✓✔])\]\s+(.+)$/u,
  change: re(`^(.{1,48}?)\\s*:?\\s+(${NUM_RE_SRC})(?:\\s*/\\s*(${NUM_RE_SRC}))?(${UNIT_RE_SRC})\\s*(?:${ARROW}|->|—>)\\s*(${NUM_RE_SRC})(?:\\s*/\\s*(${NUM_RE_SRC}))?(.{0,70})$`),
  gauge: re(`^(.{1,48}?)\\s*:?\\s+(${NUM_RE_SRC})\\s*/\\s*(${NUM_RE_SRC})(?:\\s*\\(([^)]*)\\)|\\s+[-–—]\\s+(.{1,60}))?$`),
  textChange: re(`^(?:([^:]{1,40}):\\s+)?(.{1,60}?)\\s*${ARROW}\\s*(.{1,60})$`),
  ab: /^(.{1,60}?)\s+(?:->|—>|⟶)\s+(.{1,60})$/u,
  item: /^(?:\[([^\]]{1,24})\]\s+)?(.{1,80}?)(?:\s+[x×]\s?(\d{1,6}))?(?:\s+[-–—]\s+(.+))?$/u,
  itemFirst: /^(\d{1,6})\s?[x×]\s+(.+?)(?:\s+[-–—]\s+(.+))?$/u,
  gain: /^([^:]{1,40}?)\s*:?\s+([+\-−]\d[\d.,]*%?)(?:\s+(.{1,60}))?$/u,
  key: /^([^:"“«¿¡]{1,40}?)\s*:\s+(.+)$/u,
  stat: re(`^([^\\d:"“«.!?¿¡]{1,30}?)\\s+(${NUM_RE_SRC}(?:\\s+\\([^)]{1,32}\\))?)$`),
  bullet: /^([-*•+]|\d{1,2}[.)])\s+(.+)$/u,
};

const TEXTY = new Set(['notice', 'message', 'place', 'generic']);
const zeroLed = (s: string): boolean => /^0\d/.test(s.replace(/^[+\-−]/, ''));

function parseData(s: string, rawBody: string, template: string): LineShape | null {
  if (/^["“«']/.test(s)) return null;
  let m: RegExpExecArray | null;
  if ((m = R.change.exec(s))) {
    const [, label, a, am, au, b, bm, tail] = m;
    const diff = difference(a!, b!);
    const max = bm ?? am;
    let rest = (tail ?? '').trim();
    let unit = (au ?? '').trim();
    const own = /^\(\s*[+\-−]?\d[\d.,]*%?\s*\)$/.test(rest);
    if (own) rest = '';
    const u = /^([\p{L}°€$£¥]{1,10})$/u.exec(rest);
    if (u) { unit = u[1]!; rest = ''; }
    const note = rest.replace(/^[-–—,;(]\s*/, '').replace(/\)$/, '').trim();
    const pct = a!.endsWith('%') && b!.endsWith('%') ? '%' : '';
    return {
      kind: 'change',
      label: label!.trim(),
      from: a!,
      to: b!,
      ...(max ? { max } : {}),
      diff: signed(diff) + (diff ? pct : ''),
      good: diff === 0 ? null : upIsBad(label!) ? diff < 0 : diff > 0,
      ...(unit ? { unit } : {}),
      ...(note ? { note } : {}),
    };
  }
  if ((m = R.gauge.exec(s)) && !zeroLed(m[2]!) && !zeroLed(m[3]!) && toNumber(m[3]!) > 0 && !DATED.test(fold(m[1]!))) {
    const part = Math.max(0, Math.min(1, toNumber(m[2]!) / toNumber(m[3]!)));
    const note = (m[4] && !/^\d+%$/.test(m[4])) || m[5] ? (m[5] ?? m[4]) : undefined;
    return {
      kind: 'gauge',
      label: m[1]!.trim(),
      value: m[2]!,
      max: m[3]!,
      percent: Math.round(part * 100),
      ...(note ? { note } : {}),
    };
  }
  if ((m = R.textChange.exec(s))) {
    const lhs = m[2]!.trim();
    const rhs = m[3]!.trim();
    const arrowOnly = !m[1] && /→|➜/.test(s) && (template === 'attack' || template === 'defense' || !/\d/.test(rhs));
    return arrowOnly
      ? { kind: 'between', a: lhs, b: rhs }
      : { kind: 'textChange', label: (m[1] ?? '').trim(), from: lhs, to: rhs };
  }
  if ((m = R.ab.exec(s))) return { kind: 'between', a: m[1]!.trim(), b: m[2]!.trim() };
  if ((m = R.itemFirst.exec(s))) return { kind: 'item', tag: '', name: m[2]!.trim(), qty: Number(m[1]), note: (m[3] ?? '').trim() };
  if ((m = R.item.exec(s)) && (m[1] || m[3])) {
    return { kind: 'item', tag: (m[1] ?? '').trim(), name: m[2]!.trim(), qty: m[3] ? Number(m[3]) : null, note: (m[4] ?? '').trim() };
  }
  if ((m = R.gain.exec(s))) {
    const d = toNumber(m[2]!);
    return {
      kind: 'gain',
      label: m[1]!.trim(),
      diff: signed(d) + (m[2]!.endsWith('%') ? '%' : ''),
      good: d === 0 ? null : upIsBad(m[1]!) ? d < 0 : d > 0,
      ...(m[3] ? { note: m[3].trim() } : {}),
    };
  }
  if ((m = R.key.exec(s)) && wordCount(m[1]!) <= 4 && !(/[.!?…]$/.test(m[2]!) && wordCount(m[1]!) >= 3)) {
    const rawM = /^([^:"“«¿¡]{1,48}?)\s*:\s+(.+)$/u.exec(rawBody.replace(/^\*\*([^*]+?)\*\*/, '$1'));
    const rawValue = rawM?.[2]?.trim();
    return { kind: 'key', label: m[1]!.trim(), value: m[2]!.trim(), ...(rawValue && rawValue !== m[2]!.trim() ? { rawValue } : {}) };
  }
  if ((m = R.stat.exec(s)) && wordCount(m[1]!) <= (TEXTY.has(template) ? 2 : 4)) {
    return { kind: 'stat', label: m[1]!.trim(), value: m[2]! };
  }
  return null;
}

/** Parses one line (without leading `>`) into a LineShape. */
export function parseLine(raw: string, template = 'generic'): LineShape {
  const line = raw.trim().replace(/^`([^`]+)`$/, '$1');
  if (!line) return { kind: 'gap' };
  let m: RegExpExecArray | null;
  if ((m = R.mdHead.exec(line))) return { kind: 'head', text: m[1]!.trim().replace(/:$/, '') };
  if ((m = R.boldLine.exec(line))) return { kind: 'head', bold: true, text: m[1]!.trim().replace(/:$/, '') };
  if ((m = R.colonHead.exec(line)) && wordCount(m[1]!) <= 5) return { kind: 'head', text: m[1]!.replace(/\*/g, '').trim() };
  if ((m = R.check.exec(line))) return { kind: 'check', done: m[1] !== ' ', text: m[2]!.trim() };
  const plain = line.replace(/\*\*|__/g, '');
  const bullet = R.bullet.exec(plain);
  const rawBullet = R.bullet.exec(line);
  const body = bullet ? bullet[2]! : plain;
  const rawBody = rawBullet ? rawBullet[2]! : line;
  const got = parseData(body, rawBody, template);
  if (got) return got;
  if (bullet) {
    const b = /^\d/.test(bullet[1]!) ? bullet[1]! : '•';
    return { kind: 'list', text: body, ...(rawBody !== body ? { rawText: rawBody } : {}), bullet: b };
  }
  return { kind: 'text', text: body, ...(rawBody !== body ? { rawText: rawBody } : {}) };
}

const CELL_KINDS = new Set(['change', 'gauge', 'gain', 'key', 'stat', 'item', 'textChange']);

/** Splits "HP 63/80 · MP 22/40 · Nivel 12" into inline cells when EVERY segment is data (GRA-10). */
export function parseCells(raw: string, template = 'generic'): LineShape {
  const one = parseLine(raw, template);
  if (one.kind === 'gap' || one.kind === 'head') return one;
  const stripped = raw.trim().replace(/^`([^`]+)`$/, '$1');
  const parts = stripped.split(/\s+[·|]\s+/);
  if (parts.length > 1) {
    const all = parts.map((p) => parseLine(p, template));
    if (all.every((s) => CELL_KINDS.has(s.kind))) return { kind: 'cells', cells: all };
  }
  return one;
}

const ROW_ICONS: ReadonlyArray<readonly [MenuIconId, RegExp]> = [
  ['heart', /\b(hp|pv|vida|salud|health|curacion|curado|heal\w*)\b/],
  ['drop', /\b(mp|pm|mana|magia|magic)\b/],
  ['bolt', /\b(stamina|aguante|energia|energy|focus|concentracion|chi|ki|qi|aura|coste|cost|critico|critical|crit)\b/],
  ['star', /\b(xp|exp|experiencia|experience|special|especial|karma)\b/],
  ['up', /\b(nivel|level|lv|rango|rank|grado|grade)\b/],
  ['sword', /\b(ataque|attack|atk|fuerza|strength|str|dano|damage|arma|weapon)\b/],
  ['shield', /\b(defensa|defense|defence|def|escudo|shield|bloquead\w*|blocked|resiste\w*|resist\w*|constitucion|constitution|armadura|armor|armour|cuerpo|body)\b/],
  ['boot', /\b(agilidad|agility|agi|velocidad|speed|destreza|dexterity|pies|feet)\b/],
  ['brain', /\b(inteligencia|intelligence|int|sabiduria|wisdom|cordura|sanity|mente|will|willpower|voluntad)\b/],
  ['person', /\b(raza|race|clase|class|origen|origin|especie|species)\b/],
  ['eye', /\b(percepcion|perception|sigilo|stealth|vision|precision|accuracy|punteria)\b/],
  ['talk', /\b(carisma|charisma|persuasion)\b/],
  ['clover', /\b(suerte|luck)\b/],
  ['coin', /\b(oro|gold|plata|silver|dinero|money|monedas|coins|creditos|credits|precio|price)\b/],
  ['gift', /\b(recompensa|reward)\b/],
  ['clock', /\b(duracion|duration|termina|ends|limite|limit|tiempo|time|plazo|hora|fecha|date|espera|cooldown)\b/],
  ['flame', /\b(fuego|fire|debil|weak\w*|calor)\b/],
  ['skull', /\b(muerte|death|maldicion|curse|corrupcion|corruption|veneno|poison)\b/],
  ['alert', /\b(estado|status|peligro|danger|aviso|efecto|effect|condition|condicion)\b/],
  ['spark', /\b(puntos|points|poder|power|habilidad|skill|desbloquea\w*|unlocks?)\b/],
  ['pin', /\b(lugar|place|salida\w*|exits?|planta|floor|zona|zone)\b/],
];

export function iconForLabel(label: string): MenuIconId {
  const l = fold(label);
  return (ROW_ICONS.find(([, rx]) => rx.test(l)) ?? ['dot'])[0];
}

export const RARITY_TABLE: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['common', '#bdb6cf', ['common', 'comun']],
  ['uncommon', '#8fd6a4', ['uncommon', 'pococomun']],
  ['rare', '#8fb8ff', ['rare', 'raro', 'rara']],
  ['epic', '#c99bff', ['epic', 'epico', 'epica']],
  ['legendary', '#ffb86b', ['legendary', 'legendario', 'legendaria']],
  ['mythic', '#ff8f9e', ['mythic', 'mitico', 'mitica', 'mythical']],
  ['unique', '#7fe0d6', ['unique', 'unico', 'unica', 'artifact', 'artefacto']],
  ['cursed', '#f07fa0', ['cursed', 'maldito', 'maldita']],
];

export function rarityColor(tag: string): string {
  const t = squash(tag);
  const hit = RARITY_TABLE.find(([, , words]) => words.includes(t));
  return hit ? hit[1] : '#c9bddc';
}

export const BAR_COLORS = {
  hp: '#8fd6a4',
  warn: '#f2c08d',
  low: '#ffa49c',
  mp: '#8db9ff',
  stamina: '#e8d27a',
  xp: '#b898ff',
  shield: '#a9c4d8',
  other: '#c4a6ff',
} as const;

export function barColor(label: string, pct: number): string {
  const l = fold(label);
  if (/\b(mp|pm|mana|magia)\b/.test(l)) return BAR_COLORS.mp;
  if (/\b(stamina|aguante|energia|energy)\b/.test(l)) return BAR_COLORS.stamina;
  if (/\b(xp|exp|experiencia)\b/.test(l)) return BAR_COLORS.xp;
  if (/\b(escudo|shield|bloqueado|blocked)\b/.test(l)) return BAR_COLORS.shield;
  if (/\b(hp|pv|vida|salud|health)\b/.test(l)) return pct <= 25 ? BAR_COLORS.low : pct <= 55 ? BAR_COLORS.warn : BAR_COLORS.hp;
  return BAR_COLORS.other;
}

export function pctOf(v: string, m: string): number {
  const max = toNumber(m);
  if (!Number.isFinite(max) || max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((toNumber(v) / max) * 100)));
}
