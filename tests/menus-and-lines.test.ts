import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseCells, parseLine } from '../src/core/lines.ts';
import {
  BUILTIN_MENUS,
  MENU_TONES,
  parseMenuBlock,
  parseMenuHeader,
  partialMenuText,
  renderMenuTemplates,
  validateCustomTemplateName,
  type CustomMenuTemplate,
} from '../src/core/menus.ts';
import { parseNarration } from '../src/core/markdown.ts';
import { Markdown } from '../src/components/Markdown.tsx';
import { MenuCard } from '../src/components/MenuCard.tsx';
import { buildRequest, buildSystem, outputReminder, prefixHash } from '../src/core/prompts.ts';
import { DEFAULT_PROMPTS, DEFAULT_SETTINGS, V010_NOTES, V015_MENUS, V015_SHEETS, V015_SHEET_UPDATE } from '../src/core/defaults.ts';
import { hydrateStory } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

describe('Table 4.4 — Unified line grammar (all 45 verified cases)', () => {
  it('parses every gauge, change, textChange, between, item, check, gain, key, stat, head, list, text, gap and multi-cell line', () => {
    expect(parseCells('HP 64/80')).toMatchObject({ kind: 'gauge', label: 'HP', value: '64', max: '80', percent: 80 });
    expect(parseCells('HP: 64/80')).toMatchObject({ kind: 'gauge', label: 'HP', value: '64', max: '80', percent: 80 });
    expect(parseCells('**HP:** 64/80')).toMatchObject({ kind: 'gauge', label: 'HP', value: '64', max: '80', percent: 80 });
    expect(parseCells('- HP 64/80')).toMatchObject({ kind: 'gauge', label: 'HP', value: '64', max: '80', percent: 80 });
    expect(parseCells('Vida 46 / 80')).toMatchObject({ kind: 'gauge', label: 'Vida', value: '46', max: '80', percent: 57 });
    expect(parseCells('HP 63/80 (estable)')).toMatchObject({ kind: 'gauge', label: 'HP', value: '63', max: '80', percent: 79, note: 'estable' });
    expect(parseCells('Escudo 120/100')).toMatchObject({ kind: 'gauge', label: 'Escudo', value: '120', max: '100', percent: 100 });
    expect(parseCells('Ronda 3/5')).toMatchObject({ kind: 'gauge', label: 'Ronda', value: '3', max: '5', percent: 60 });
    expect(parseCells('Fecha: 12/05')).toMatchObject({ kind: 'key', label: 'Fecha', value: '12/05' });

    expect(parseCells('HP 64/80 => 46/80')).toMatchObject({ kind: 'change', label: 'HP', from: '64', to: '46', max: '80', diff: '−18', good: false });
    expect(parseCells('HP: 64/80 → 46/80 (-18)')).toMatchObject({ kind: 'change', label: 'HP', from: '64', to: '46', max: '80', diff: '−18', good: false });
    expect(parseCells('MP 40/60 -> 28/60')).toMatchObject({ kind: 'change', label: 'MP', from: '40', to: '28', max: '60', diff: '−12', good: false });
    expect(parseCells('HP 64/80 => 46/80 tras el golpe')).toMatchObject({ kind: 'change', label: 'HP', from: '64', to: '46', max: '80', diff: '−18', good: false, note: 'tras el golpe' });
    expect(parseCells('Fuerza 12 => 14')).toMatchObject({ kind: 'change', label: 'Fuerza', from: '12', to: '14', diff: '+2', good: true });
    expect(parseCells('Ataque 128 => 134 (+6)')).toMatchObject({ kind: 'change', label: 'Ataque', from: '128', to: '134', diff: '+6', good: true });
    expect(parseCells('Oro 1,250 => 1,400')).toMatchObject({ kind: 'change', label: 'Oro', from: '1,250', to: '1,400', diff: '+150', good: true });
    expect(parseCells('Max HP 1.977 => 2.372')).toMatchObject({ kind: 'change', label: 'Max HP', from: '1.977', to: '2.372', diff: '+395', good: true });
    expect(parseCells('Oro 340g => 415g')).toMatchObject({ kind: 'change', label: 'Oro', from: '340', to: '415', unit: 'g', diff: '+75', good: true });
    expect(parseCells('Peso: 3,5 => 4 kg')).toMatchObject({ kind: 'change', label: 'Peso', from: '3,5', to: '4', unit: 'kg', diff: '+0.5', good: true });
    expect(parseCells('Crítico 5% => 7%')).toMatchObject({ kind: 'change', label: 'Crítico', from: '5%', to: '7%', diff: '+2%', good: true });
    expect(parseCells('Corrupción 10% => 25%')).toMatchObject({ kind: 'change', label: 'Corrupción', from: '10%', to: '25%', diff: '+15%', good: false });

    expect(parseCells('Rango: D => C')).toMatchObject({ kind: 'textChange', label: 'Rango', from: 'D', to: 'C' });
    expect(parseCells('Bruna -> Capitán bandido')).toMatchObject({ kind: 'between', a: 'Bruna', b: 'Capitán bandido' });
    expect(parseCells('Bruna → Capitán bandido')).toMatchObject({ kind: 'between', a: 'Bruna', b: 'Capitán bandido' });

    expect(parseCells('[Rare] Daga de ceniza x1 - arde al contacto')).toMatchObject({ kind: 'item', tag: 'Rare', name: 'Daga de ceniza', qty: 1, note: 'arde al contacto' });
    expect(parseCells('Poción menor x2')).toMatchObject({ kind: 'item', tag: '', name: 'Poción menor', qty: 2 });
    expect(parseCells('2x Poción menor')).toMatchObject({ kind: 'item', tag: '', name: 'Poción menor', qty: 2 });

    expect(parseCells('- [x] Hablar con el capataz')).toMatchObject({ kind: 'check', done: true, text: 'Hablar con el capataz' });
    expect(parseCells('- [ ] Volver antes del alba')).toMatchObject({ kind: 'check', done: false, text: 'Volver antes del alba' });

    expect(parseCells('XP +50')).toMatchObject({ kind: 'gain', label: 'XP', diff: '+50', good: true });
    expect(parseCells('Oro: -30')).toMatchObject({ kind: 'gain', label: 'Oro', diff: '−30', good: false });
    expect(parseCells('Fuerza +2 hasta el alba')).toMatchObject({ kind: 'gain', label: 'Fuerza', diff: '+2', good: true, note: 'hasta el alba' });

    expect(parseCells('Recompensa: 200 de oro')).toMatchObject({ kind: 'key', label: 'Recompensa', value: '200 de oro' });
    expect(parseCells('Planta -3: sin acceso')).toMatchObject({ kind: 'key', label: 'Planta -3', value: 'sin acceso' });
    expect(parseCells('Última parada: planta -4')).toMatchObject({ kind: 'key', label: 'Última parada', value: 'planta -4' });

    expect(parseCells('Nivel 12')).toMatchObject({ kind: 'stat', label: 'Nivel', value: '12' });
    expect(parseCells('Crítico 5%')).toMatchObject({ kind: 'stat', label: 'Crítico', value: '5%' });
    expect(parseCells('Objetivos:')).toMatchObject({ kind: 'head', text: 'Objetivos' });
    expect(parseCells('- texto suelto')).toMatchObject({ kind: 'list', text: 'texto suelto' });
    expect(parseCells('La voz dice: no abras la puerta.')).toMatchObject({ kind: 'text', text: 'La voz dice: no abras la puerta.' });
    expect(parseCells('"Espera: hay alguien ahí."')).toMatchObject({ kind: 'text', text: '"Espera: hay alguien ahí."' });
    expect(parseCells('No tiene ojos, pero gira hacia tu voz.')).toMatchObject({ kind: 'text', text: 'No tiene ojos, pero gira hacia tu voz.' });
    expect(parseCells('Bienvenida a la planta 12', 'notice')).toMatchObject({ kind: 'text', text: 'Bienvenida a la planta 12' });
    expect(parseLine('')).toEqual({ kind: 'gap' });

    const multi = parseCells('HP 63/80 · MP 22/40 · Nivel 12');
    expect(multi.kind).toBe('cells');
    if (multi.kind === 'cells') {
      expect(multi.cells).toHaveLength(3);
      expect(multi.cells[0]).toMatchObject({ kind: 'gauge', label: 'HP', percent: 79 });
      expect(multi.cells[1]).toMatchObject({ kind: 'gauge', label: 'MP', percent: 55 });
      expect(multi.cells[2]).toMatchObject({ kind: 'stat', label: 'Nivel', value: '12' });
    }
    expect(parseCells('Llueve · hace frío')).toMatchObject({ kind: 'text', text: 'Llueve · hace frío' });
  });
});

describe('Table 5.2 — Menu headers, aliases, tones, custom templates & streaming', () => {
  it('parses all 14 header cases from Table 5.2', () => {
    expect(parseMenuHeader('[attack] Tajo rápido')).toMatchObject({ template: 'attack', tone: '', tag: '', title: 'Tajo rápido' });
    expect(parseMenuHeader('[ATAQUE] Tajo')).toMatchObject({ template: 'attack', tone: '', tag: '', title: 'Tajo' });
    expect(parseMenuHeader('**[attack] Tajo**')).toMatchObject({ template: 'attack', tone: '', tag: '', title: 'Tajo' });
    expect(parseMenuHeader('[level up] Nivel 13')).toMatchObject({ template: 'levelup', tone: '', tag: '', title: 'Nivel 13' });
    expect(parseMenuHeader('[generic corrupted] El pacto')).toMatchObject({ template: 'generic', tone: 'corrupted', tag: '', title: 'El pacto' });
    expect(parseMenuHeader('[corrupted] El pacto')).toMatchObject({ template: 'generic', tone: 'corrupted', tag: '', title: 'El pacto' });
    expect(parseMenuHeader('[danger] Alarma')).toMatchObject({ template: 'notice', tone: 'danger', tag: '', title: 'Alarma' });
    expect(parseMenuHeader('[attack fire] Tajo')).toMatchObject({ template: 'attack', tone: '', tag: 'fire', title: 'Tajo' });
    expect(parseMenuHeader('[System Alert] Zona sellada')).toMatchObject({ template: 'notice', tone: '', tag: 'Alert', title: 'Zona sellada' });
    expect(parseMenuHeader('[prophecy] La tercera noche')).toMatchObject({ template: 'generic', tone: '', tag: 'prophecy', title: 'La tercera noche' });
    expect(parseMenuHeader('[attack]')).toMatchObject({ template: 'attack', tone: '', tag: '', title: '' });

    expect(parseMenuBlock('> **Aviso del Sistema**\n>\n> Nivel 12 => 13')).toMatchObject({ template: 'generic', title: 'Aviso del Sistema' });
    expect(parseMenuBlock('> Cosas\n>\n> Oro 100')).toMatchObject({ template: 'generic', title: 'Cosas' });
    const rareItems = parseMenuBlock('> [Rare] Daga de ceniza x1\n> Poción menor x2');
    expect(rareItems).toMatchObject({ template: 'generic', title: '' });
    expect(rareItems?.rows[0]).toMatchObject({ kind: 'item', tag: 'Rare', name: 'Daga de ceniza', qty: 1 });
  });

  it('supports MEN-6 bracket header right outside a > block', () => {
    const blocks = parseNarration('[attack] Tajo rápido\n> Bruna -> Bandido\n> HP 64/80 => 46/80');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe('panel');
    const html = renderToStaticMarkup(createElement(Markdown, { text: '[attack] Tajo rápido\n> Bruna -> Bandido\n> HP 64/80 => 46/80' }));
    expect(html).toContain('t-attack');
    expect(html).toContain('Tajo rápido');
  });

  it('shows semicolon-separated values as rows, also when the whole card sits on its header line', () => {
    const rows = ['between', 'text', 'stat', 'change', 'key'];
    const card = parseMenuBlock('> [attack] Clash\n> Ada -> Oni; Axe (blind; Focus); Damage 7; HP 9/9 => 2/9; Effect: dazed');
    expect(card).toMatchObject({ title: 'Clash', rows: rows.map(kind => ({ kind })) });
    expect(parseMenuBlock('> [attack] Ada -> Oni; Axe (blind; Focus); Damage 7; HP 9/9 => 2/9; Effect: dazed'))
      .toMatchObject({ title: 'Ada -> Oni', rows: rows.slice(1).map(kind => ({ kind })) });
    expect(parseMenuBlock('> [loot] Vault\n> Ear x5 · Iron blade x5 (auto-stored), Map x1')?.rows).toMatchObject([
      { kind: 'item', name: 'Ear', qty: 5 }, { kind: 'item', name: 'Iron blade', qty: 5, note: 'auto-stored' }, { kind: 'item', name: 'Map', qty: 1 }]);
    expect(parseMenuBlock('> [skill] Chop\n> Effect: one heavy blow; it leaves you open.')?.rows).toHaveLength(1);
    expect(parseMenuBlock('> [message] Mara\n> Bring rope; HP 3/4; Gold: 2')?.rows).toHaveLength(1);
    expect(parseMenuBlock('> [notice] He waits; she leaves; they talk.')).toMatchObject({ title: 'He waits; she leaves; they talk.' });
  });

  it('hides unfinished brackets and short partial lines while streaming (MEN-14, MEN-15)', () => {
    expect(partialMenuText('> [att')).toBe('');
    expect(partialMenuText('> [attack] Tajo\n> HP 64')).toBe('> [attack] Tajo');
    const longProse = '> [message] Mira\n> Esta frase es claramente mucho más larga de cuarenta y ocho caracteres para revelarse';
    expect(partialMenuText(longProse)).toBe(longProse);
  });

  it('renders all 17 built-in templates and all 4 tones cleanly without raw syntax', () => {
    for (const spec of BUILTIN_MENUS) {
      const html = renderToStaticMarkup(createElement(MenuCard, { raw: spec.sample }));
      expect(html, spec.id).toContain(`t-${spec.id}`);
      expect(html, spec.id).toContain('role="group"');
      expect(html, spec.id).not.toContain(`[${spec.id}]`);
    }
    for (const tone of MENU_TONES) {
      const html = renderToStaticMarkup(createElement(MenuCard, { raw: `> [generic ${tone}] Test\n> Line one` }));
      expect(html, tone).toContain(`tone-${tone}`);
    }
  });

  it('validates custom templates (MEN-30) and renders them before generic in {{templates}}', () => {
    expect(validateCustomTemplateName('a')).toBe('Use one word: letters a–z, numbers or hyphens.');
    expect(validateCustomTemplateName('two words')).toBe('Use one word: letters a–z, numbers or hyphens.');
    expect(validateCustomTemplateName('attack')).toBe('That name is already in use.');
    expect(validateCustomTemplateName('ataque')).toBe('That name is already in use.');
    expect(validateCustomTemplateName('danger')).toBe('That name is already in use.');
    expect(validateCustomTemplateName('prophecy')).toBeNull();

    const custom: CustomMenuTemplate[] = [{ name: 'prophecy', use: 'a vision of what may come', base: 'message', icon: 'eye', color: 'violet' }];
    expect(validateCustomTemplateName('prophecy', custom)).toBe('That name is already in use.');
    const list = renderMenuTemplates({ enabled: true, off: ['shop'], custom });
    expect(list).not.toContain('shop:');
    expect(list.indexOf('prophecy:')).toBeLessThan(list.indexOf('generic:'));

    const html = renderToStaticMarkup(createElement(MenuCard, { raw: '> [prophecy] Third Night\n> The tower falls.', custom }));
    expect(html).toContain('t-message');
    expect(html).toContain('Third Night');
  });

  it('pairs each enabled ID with row examples, even for an override or a custom template with its base off', () => {
    const custom: CustomMenuTemplate[] = [{ name: 'errand', use: 'delivery goals', base: 'quest', icon: 'scroll', color: 'blue' }];
    const list = renderMenuTemplates({ enabled: true, off: ['quest'], custom, uses: { status: 'when resting' } });
    expect(list).not.toMatch(/^quest:/m);
    expect(list).toMatch(/^errand: delivery goals .*- \[ \] /m);
    expect(list).toMatch(/^status: when resting .*HP \d+\/\d+/m);
    for (const row of list.split('\n')) {
      const [id] = row.split(':');
      const examples = row.split(' | ')[1]!.split('; ');
      const card = parseMenuBlock(`> [${id}] Title\n> ${examples.join('\n> ')}`, custom);
      expect(card?.template).toBe(id);
      expect(card?.rows.length).toBeGreaterThan(0);
    }
  });

  it('keeps prompt byte-identical when menus are off, caches stably when on, and ignores menus in paragraph count', () => {
    const base = createSampleStory(false);
    const offStory = { ...base, play: { ...base.play!, menus: { enabled: false } } };
    const absentStory = { ...base, play: { ...base.play!, menus: undefined } };
    expect(buildSystem(offStory)).toBe(buildSystem(absentStory));

    const onStory = { ...base, play: { ...base.play!, menus: { enabled: true } } };
    const sys = buildSystem(onStory);
    expect(sys).toContain('## Menus');
    expect(sys.indexOf('## Menus')).toBeGreaterThan(sys.indexOf('Narrative preferences'));
    expect(sys.indexOf('## Menus')).toBeLessThan(sys.indexOf(onStory.title));
    const r1 = buildRequest(onStory, { ...DEFAULT_SETTINGS, model: 'test-model', provider: undefined, reasoning: undefined }, 'Action 1');
    const r2 = buildRequest(onStory, { ...DEFAULT_SETTINGS, model: 'test-model', provider: undefined, reasoning: undefined }, 'Action 2');
    expect(r1.ok && r2.ok && prefixHash(r1.body) === prefixHash(r2.body)).toBe(true);

    // Menus do not count as paragraphs for previousOverrun
    const withMenu = {
      ...onStory,
      play: { ...onStory.play!, responseLength: 'short' as const },
      turns: [{
        id: 't1', kind: 'action' as const, input: 'Strike',
        narration: 'One short paragraph.\n\n> [attack] Slash\n> A -> B\n> Damage: 10\n> HP 20/20 => 10/20\n\n> [loot] Coin\n> Gold +10\n\nSecond short paragraph.',
        createdAt: 1, source: 'api' as const, model: 'm', usage: null, toolEvents: [], exchange: [], snapshot: null, prefixHash: null, firstDiff: null,
        rounds: [{ usage: null, finishReason: 'stop', reasoning: null, purpose: 'narration' as const }],
      }],
    };
    expect(outputReminder(withMenu)).not.toContain('Previous passage:');
  });

  it('adds the Now line to narrator notes and auto-upgrades untouched 0.10.0 notes prompt (NOT-1..3)', () => {
    expect(DEFAULT_PROMPTS.notes).toContain('- Now: the day and the hour in the story and where everyone is, while it matters.');
    const oldStory = { ...createSampleStory(false), prompts: { ...DEFAULT_PROMPTS, notes: V010_NOTES } };
    const hydrated = hydrateStory(oldStory);
    expect(hydrated?.prompts.notes).toBe(DEFAULT_PROMPTS.notes);
    const customNotes = { ...createSampleStory(false), prompts: { ...DEFAULT_PROMPTS, notes: 'My custom notes prompt' } };
    expect(hydrateStory(customNotes)?.prompts.notes).toBe('My custom notes prompt');
  });

  it('upgrades only untouched menu and sheet instructions when loading a saved story', () => {
    const story = createSampleStory(false);
    const old = { menus: V015_MENUS, sheets: V015_SHEETS, sheetUpdate: V015_SHEET_UPDATE };
    const load = (changes: typeof old) => hydrateStory({ ...story, prompts: { ...story.prompts, ...changes } })!.prompts;
    const updated = load(old);
    for (const key of ['menus', 'sheets', 'sheetUpdate'] as const) expect(updated[key]).toBe(DEFAULT_PROMPTS[key]);
    const custom = { menus: `${old.menus}\nKeep headings short.`, sheets: '', sheetUpdate: 'Track the tide.' };
    expect(load(custom)).toMatchObject(custom);
  });

  it('splits consecutive [template] menus separated by blank lines while keeping untagged legacy panels merged', () => {
    const multi = [
      '> [notice] Origin Configuration',
      '> Choose your origin.',
      '',
      '> [quest] First Night',
      '> - [ ] Reach Carne Village',
      '',
      '> [attack] Quick Slash',
      '> You -> Goblin',
      '> Damage: 18 slash',
    ].join('\n');
    expect(parseNarration(multi).filter((b) => b.kind === 'panel')).toHaveLength(3);

    const legacy = '> **Status**\n> **HP:** 10/10\n\n> **MP:** 5/5';
    expect(parseNarration(legacy).filter((b) => b.kind === 'panel')).toHaveLength(1);
  });
});
