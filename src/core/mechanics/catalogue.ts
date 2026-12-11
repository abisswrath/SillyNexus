import type { CustomFunctionDef, MechanicsSettings, MechToolName, ToolSchema } from '../types.ts';
import { MECH_TOOLS, QUEST_STATUSES, SHEET_STATUSES } from '../types.ts';
import { choice, fail, integer, isObj, obj, statValue, text } from './common.ts';
import { customToolSchemas } from './custom.ts';

type Schema = { type: 'string' | 'integer' | 'boolean' | 'array' | 'object'; description?: string; enum?: readonly string[];
  properties?: Record<string, Schema>; additionalProperties?: false; required?: readonly string[]; items?: Schema };
const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
const one = (options: readonly string[], description?: string): Schema => ({ ...str(description), enum: options });
const num = (description?: string): Schema => ({ type: 'integer', ...(description ? { description } : {}) });
const bool = (description?: string): Schema => ({ type: 'boolean', ...(description ? { description } : {}) });
const arr = (items: Schema, description?: string): Schema => ({ type: 'array', items, ...(description ? { description } : {}) });
const object = (properties: Record<string, Schema>, required: string[] = []): Schema =>
  ({ type: 'object', additionalProperties: false, ...(required.length ? { required } : {}), properties });
const sources = ['loot', 'gift', 'crafted'] as const;
const ordinal = num('Occurrence of this exact action in this turn version, including Extend. Default 1; use 2 for a deliberate second action. Resends use the same ordinal.');
const repeat = bool('Legacy flag; does not repeat an action. Use actionOrdinal for a new occurrence.');

export const OP_FIELDS = {
  set_stat: ['name', 'value', 'max'], add_stat: ['name', 'amount'], remove_stat: ['name'],
  add_item: ['name', 'qty', 'source', 'text'], remove_item: ['name', 'qty'], equip: ['name'], unequip: ['name'],
  give: ['name', 'qty', 'to'], buy: ['name', 'qty', 'price', 'currency', 'from'], sell: ['name', 'qty', 'price', 'currency', 'to'],
  add_ability: ['name', 'text'], remove_ability: ['name'], add_condition: ['name', 'note'], remove_condition: ['name'],
  set_status: ['status'], set_notes: ['text'], delete: [],
} as const;
export type Op = keyof typeof OP_FIELDS;
export const opSchema = object({
  sheet: str('Id, name or alias of the sheet.'), op: one(Object.keys(OP_FIELDS)),
  name: str('Stat, item, ability or condition name.'), value: str('set_stat: new value (number or short text).'),
  max: num('set_stat: new maximum for a gauge.'), amount: num('add_stat: signed change, e.g. -3.'),
  qty: num('Item or transfer quantity (default 1).'), price: num('buy/sell: total price for all units, charged exactly once.'),
  currency: str('buy/sell: counter stat used as money (default from settings).'),
  to: str('Required by give (recipient) and sell (paying buyer).'), from: str('Required by buy: sheet selling the stock.'),
  source: one(sources, 'Required by add_item: unowned loot, untracked unpaid gift, or newly crafted item. Transfer owned goods with give. Never substitute for a rejected trade.'),
  text: str('add_item notes, add_ability text or set_notes text.'), note: str('add_condition note.'),
  status: one(SHEET_STATUSES),
}, ['sheet', 'op']);
const tools: Record<MechToolName, { description: string; parameters: Schema }> = {
  roll_dice: {
    description: 'Roll dice in the app for an uncertain outcome. Decide the check, modifier and target before calling; the result is final and you narrate from it.',
    parameters: object({
      check: str('What is attempted, e.g. "Kael climbs the wet wall".'), notation: str('Dice such as 1d20, 2d6, 4d6kh3 or 2d20kl1.'),
      modifier: num('Flat bonus or penalty added to the dice.'), target: num('Difficulty the total is compared with; omit when there is none.'),
      sheet: str('Id, name or alias of the sheet rolling, if any.'), actionOrdinal: ordinal, repeat,
    }, ['check', 'notation']),
  },
  create_sheet: {
    description: 'Create the first sheet for a character or creature, including the designated protagonist. Use edit_sheets if they already have one.',
    parameters: object({
      name: str(), kind: one(['companion', 'npc', 'monster', 'creature', 'protagonist'], 'creature = temporary extra that may later be deleted. protagonist = the player character already designated in the cast.'),
      aliases: arr(str()), cast: str('Cast member id or name. For protagonist, omit to link the designated player, or give that player explicitly.'), status: one(['active', 'absent'], 'Default active; a protagonist must be active.'),
      stats: arr(object({ name: str(), value: str('A number such as 12, or short text.'), max: num() }, ['name', 'value'])),
      items: arr(object({ name: str(), qty: num(), equipped: bool(), notes: str() }, ['name'])),
      abilities: arr(object({ name: str(), text: str() }, ['name', 'text'])),
      conditions: arr(object({ name: str(), note: str() }, ['name'])), notes: str(), reason: str('Short why, for the record.'),
    }, ['name', 'kind']),
  },
  edit_sheets: {
    description: 'Change sheets in one all-or-nothing batch. One buy (from seller) OR sell (to buyer) settles stock and both balances. Do not add a mirror, payment or stock leg. Use give for an unpaid transfer; add_item only for an unowned acquisition.',
    parameters: object({ ops: arr(opSchema), reason: str(), actionOrdinal: ordinal, repeat }, ['ops']),
  },
  read_sheet: {
    description: 'Fetch the full current sheet of a character listed as omitted, absent or archived. Sheets already shown in the context are current; do not read them again.',
    parameters: object({ sheet: str('Id, name or alias.') }, ['sheet']),
  },
  update_journal: {
    description: 'Update the campaign journal when the situation, objectives or quests change. Omitted fields stay unchanged.',
    parameters: object({
      situation: str('Current situation in a few concise sentences (replaces the previous one; max 1000 characters).'),
      objectives: arr(str(), 'Full new list of current objectives.'),
      quests: arr(object({
        id: str('Existing quest id to update; omit to add a quest.'),
        title: str('Quest title (required when adding a new quest; optional when updating an existing quest by id).'),
        status: one(QUEST_STATUSES),
        progress: str(),
      }, ['status'])),
      reason: str(),
    }),
  },
};

function describe(schema: Schema, path: string, overrides: Record<string, string>, skipOwn = false): Schema {
  const out = { ...schema };
  if (!skipOwn && Object.hasOwn(overrides, path)) out.description = overrides[path];
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, describe(v, `${path}.${k}`, overrides)]));
  if (schema.items) out.items = describe(schema.items, path, overrides, true);
  return out;
}
export function offered(settings: MechanicsSettings): MechToolName[] {
  if (!settings.enabled || !settings.functions) return [];
  return MECH_TOOLS.filter((n) => (n !== 'roll_dice' || settings.dice !== 'off') && (n !== 'update_journal' || settings.journal));
}
export function toolCatalogue(settings: MechanicsSettings, customFunctions?: readonly CustomFunctionDef[]): ToolSchema[] {
  const builtin = offered(settings).map((name) => {
    const tool = tools[name];
    return { type: 'function' as const, function: {
      name, description: settings.descriptions[name] ?? tool.description,
      parameters: describe(tool.parameters, name, settings.descriptions, true),
    } };
  });
  if (!settings.enabled || !settings.functions) return builtin;
  return [...builtin, ...customToolSchemas(customFunctions, { allowDice: settings.dice !== 'off' })];
}
export function validDescriptionKey(path: string): boolean {
  const [name, ...parts] = path.split('.');
  const tool = MECH_TOOLS.find((n) => n === name);
  if (!tool) return false;
  let node = tools[tool].parameters;
  for (const part of parts) {
    const props = (node.items ?? node).properties;
    if (!props || !Object.hasOwn(props, part)) return false;
    node = props[part]!;
  }
  return true;
}

function validate(node: Schema, value: unknown, path: string): void {
  if (node.type === 'object' && node.properties) {
    if (!isObj(value)) fail('invalid_arguments', `${path} must be an object`);
    const allowed = Object.keys(node.properties).join(', ');
    for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) fail('invalid_arguments', `Missing ${path}.${key}; allowed: ${allowed}`);
    for (const [k, v] of Object.entries(value)) {
      if (!Object.hasOwn(node.properties, k)) fail('invalid_arguments', `Unexpected ${path}.${k}; allowed: ${allowed}`);
      validate(node.properties[k]!, v, `${path}.${k}`);
    }
  } else if (node.type === 'array' && node.items) {
    if (!Array.isArray(value)) fail('invalid_arguments', `${path} must be an array`);
    // editBatch validates each verb against its own fields before evaluating resources.
    if (path !== 'edit_sheets.ops') value.forEach((v) => validate(node.items!, v, path));
  } else if (node.type === 'integer' || (path.endsWith('.value') && typeof value === 'number')) {
    if (path.endsWith('.actionOrdinal')) integer(value, path, 1);
    else integer(value, path);
  } else if (typeof value !== node.type || (node.enum && !node.enum.includes(String(value)))) {
    fail('invalid_arguments', `${path} must be ${node.enum ? `one of ${node.enum.join(', ')}` : `a ${node.type}`}`);
  }
}
export const validateArgs = (name: MechToolName, value: unknown) => validate(tools[name].parameters, value, name);
export function parseOp(value: unknown) {
  const row = obj(value, 'op'), op = choice(row.op, 'op', Object.keys(OP_FIELDS) as Op[]);
  const allowed: string[] = ['sheet', 'op', ...OP_FIELDS[op]];
  for (const k of Object.keys(row)) if (!allowed.includes(k)) {
    const tip = op === 'add_item' && (k === 'notes' || k === 'note') ? '; use text for item notes' : '';
    fail('invalid_arguments', `Unexpected ${op}.${k}; allowed: ${allowed.join(', ')}${tip}`);
  }
  validate(opSchema, row, op);
  const name = allowed.includes('name') ? text(row.name, `${op}.name`, 60) : '';
  const qty = row.qty === undefined ? 1 : integer(row.qty, `${op}.qty`, 1, 10000);
  if (op === 'buy' || op === 'sell') {
    integer(row.price, `${op}.price`, 0);
    if (row.currency !== undefined) text(row.currency, `${op}.currency`, 60);
  }
  if (op === 'buy') text(row.from, 'buy.from (selling sheet)', 64);
  if (op === 'sell' || op === 'give') text(row.to, `${op}.to (receiving sheet)`, 64);
  if (op === 'add_item') {
    choice(row.source, 'add_item.source', sources);
    if (row.text !== undefined) text(row.text, 'item notes', 200, true);
  }
  if (op === 'set_stat') {
    if (row.max === undefined && row.value === undefined) fail('invalid_arguments', 'set_stat needs value and/or max');
    if (row.max !== undefined) integer(row.max, 'max', 0);
    if (row.value !== undefined) {
      const v = statValue(row.value);
      if (typeof v === 'string' && row.max !== undefined) fail('invalid_arguments', 'Text stats cannot have a max');
    }
  }
  if (op === 'add_stat') integer(row.amount, 'add_stat.amount');
  if (op === 'set_notes' || op === 'add_ability') text(row.text, `${op}.text`, op === 'set_notes' ? 600 : 300, true);
  if (op === 'set_status') choice(row.status, 'set_status.status', SHEET_STATUSES);
  if (row.note !== undefined) text(row.note, 'condition note', 200, true);
  return { row, op, name, qty };
}
