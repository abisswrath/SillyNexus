import { memo, type ReactNode } from 'react';
import type { LiveFunctionActivity } from '../core/runTurn.ts';
import type { DiceResult, MechReceipt, SheetChangeSet } from '../core/types.ts';
import { fieldLabel, journalFacts, readableValue, readSheetName, rejectionReason, sheetSnapshot, type Fact } from './outcomeText.ts';
import './MechanicalOutcomes.css';

interface Props {
  receipts?: readonly MechReceipt[];
  rolls?: readonly DiceResult[];
}

function Entry({ title, state, label, rejected, children }: {
  title: string; state: string; label?: string; rejected?: boolean; children?: ReactNode;
}) {
  return <div className={`outcome-entry${rejected ? ' mech-rejected' : ''}`} role="group" aria-label={label ?? title}>
    <div className="outcome-head"><strong>{title}</strong><span className="outcome-state">{state}</span></div>
    {children}
  </div>;
}

function Roll({ roll: r, who }: { roll: DiceResult; who: 'Player roll' | 'DM roll' }) {
  const verdict = r.success === null ? 'Not recorded' : (r.success ? 'Success' : 'Failure') +
    (r.margin === null || r.margin === 0 ? '' : ` by ${Math.abs(r.margin)}`);
  const check = readableValue(r.check);
  return <Entry title={check} state={who} label={`${who}: ${check}`}>
    <dl className="outcome-score">
      <div><dt>Total</dt><dd>{r.total}</dd></div>
      <div><dt>Target</dt><dd>{r.target ?? 'None'}</dd></div>
      {r.target !== null && <div><dt>Result</dt><dd>{verdict}</dd></div>}
    </dl>
    <dl className="outcome-roll-detail">
      <div><dt>Dice</dt><dd>{r.notation}</dd></div>
      <div><dt>Faces</dt><dd>{r.faces.join(', ')}</dd></div>
      {!!r.kept?.length && <div><dt>Kept</dt><dd>{r.kept.join(', ')}</dd></div>}
      {r.modifier !== 0 && <div><dt>Modifier</dt><dd>{r.modifier > 0 ? '+' : ''}{r.modifier}</dd></div>}
    </dl>
  </Entry>;
}

function Fold({ long, label, children }: { long: boolean; label: string; children: ReactNode }) {
  return long ? <details className="outcome-fold"><summary>{label}</summary>{children}</details> : children;
}

function Facts({ rows, label }: { rows: readonly Fact[]; label: string }) {
  return <Fold long={rows.length > 4 || rows.some(([, v]) => v.length > 160)} label={label}>
    <dl className="outcome-facts" aria-label={label}>
      {rows.map(([key, text], i) => <div key={i}><dt>{key}</dt><dd>{readableValue(text)}</dd></div>)}
    </dl>
  </Fold>;
}

function Value({ value }: { value: string | null }) {
  return value === null || value === ''
    ? <span className="outcome-muted">{value === null ? 'None' : 'Empty'}</span> : readableValue(value);
}

function Changes({ sheet }: { sheet: SheetChangeSet }) {
  const fields = sheet.changes;
  const long = fields.length > 4 || fields.some((f) => (f.before?.length ?? 0) + (f.after?.length ?? 0) > 160);
  return <Fold long={long} label={`View ${fields.length} ${fields.length === 1 ? 'field' : 'fields'}`}>
    <table className="outcome-changes">
      <caption className="sr">{readableValue(sheet.name)} field changes</caption>
      <thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
      <tbody>{fields.map((f, i) => <tr key={i}>
        <th scope="row">{readableValue(fieldLabel(f.field))}</th>
        <td><Value value={f.before} /></td>
        <td><Value value={f.after} />{f.clamped && <small className="outcome-limit">Clamped to limit</small>}</td>
      </tr>)}</tbody>
    </table>
  </Fold>;
}

const functions = new Map<string, string>([
  ['roll_dice', 'DM roll'], ['edit_sheets', 'Sheet edit'], ['read_sheet', 'Sheet read'],
  ['create_sheet', 'Sheet creation'], ['update_journal', 'Journal update'],
  ['read_codex', 'Codex lookup'], ['update_codex', 'LIVE record'], ['sheet_ai', 'Sheet AI'], ['update_sheets', 'Sheet changes'],
  ['create_character_sheet', 'New character sheet'], ['read_character_sheet', 'Sheet lookup'],
]);

function Reasons({ lines }: { lines: readonly string[] }) {
  return lines.length ? <ul className="outcome-reasons">{lines.map((line, i) => <li key={i}>{line}</li>)}</ul> : null;
}

function Unapplied({ receipt: r }: { receipt: MechReceipt }) {
  const title = functions.get(r.tool) ?? (/^[\w.-]{1,64}$/.test(r.tool) ? `Unknown function: ${r.tool}` : 'Unknown function');
  const duplicate = r.code === 'duplicate';
  return <Entry title={title} state="Not applied" rejected>
    <p>{duplicate
      ? `Duplicate${r.duplicateOf ? ` of receipt #${r.duplicateOf}` : ' call'}. Nothing was applied again.`
      : r.code === 'not_applied' && r.lines.length > 1 ? 'Nothing was saved:' : rejectionReason(r.code)}</p>
    {r.code === 'not_applied' && <Reasons lines={r.lines.slice(1)} />}
  </Entry>;
}

function Receipt({ receipt: r }: { receipt: MechReceipt }) {
  // A rejected receipt may quote the original successful result; it is never another roll or change.
  if (!r.ok) return <Unapplied receipt={r} />;
  switch (r.tool) {
    case 'update_sheets':
    case 'create_character_sheet':
      return r.changes?.length ? <>
        {r.changes.map(s => <Entry key={s.sheetId} title={s.created ? `New sheet: ${readableValue(s.name)}` : readableValue(s.name)} state="Saved">
          <Changes sheet={s} />
        </Entry>)}
        {r.code === 'partial' && <Entry title="Other rows" state="Not saved" rejected><Reasons lines={r.lines.slice(1)} /></Entry>}
      </> : <Entry title={functions.get(r.tool)!} state="Recorded">{r.lines.map((line, i) => <p key={i}>{line}</p>)}</Entry>;
    case 'read_codex':
    case 'read_character_sheet':
    case 'update_codex':
    case 'sheet_ai':
      return <Entry title={functions.get(r.tool)!} state={r.tool.startsWith('read_') ? 'Read only' : 'Recorded'}>
        {r.lines.map((line, i) => <p key={i}>{line}</p>)}
      </Entry>;
    case 'roll_dice':
      return r.rolls?.length ? r.rolls.map((roll, i) => <Roll key={i} roll={roll} who="DM roll" />)
        : <Entry title="DM roll" state="Recorded"><p>Roll details were not recorded.</p></Entry>;
    case 'create_sheet': case 'edit_sheets': {
      const snapshot = r.tool === 'create_sheet' ? sheetSnapshot(r) : undefined;
      if (!r.changes?.length) return <Entry title={snapshot ? `Created ${readableValue(snapshot.name)}` : functions.get(r.tool)!} state="Applied">
        {snapshot ? <Facts rows={snapshot.rows} label="Sheet details" /> : <p>Field changes were not recorded.</p>}
      </Entry>;
      return r.changes.map((s, i) => {
        const name = readableValue(s.name) || 'Unnamed sheet';
        const unchanged = s.changes.length > 0 && s.changes.every((f) => f.before === f.after);
        return <Entry key={`${s.sheetId}-${i}`} title={s.deleted ? `Deleted ${name}` : s.created ? `Created ${name}` : name}
          state={!s.created && !s.deleted && unchanged ? 'No change' : 'Applied'}>
          {s.changes.length > 0 && <Changes sheet={s} />}
          {snapshot?.name === s.name && <Facts rows={snapshot.rows} label="Sheet details" />}
          {!s.created && !s.deleted && !s.changes.length && <p>Field changes were not recorded.</p>}
        </Entry>;
      });
    }
    case 'read_sheet': {
      const snapshot = sheetSnapshot(r), name = readSheetName(r) ?? snapshot?.name;
      return <Entry title={name ? `Read ${readableValue(name)}` : 'Sheet read'} state="Read only">
        {snapshot && snapshot.name === name ? <Facts rows={snapshot.rows} label="Sheet details" /> : <p>Sheet details were not recorded.</p>}
      </Entry>;
    }
    case 'update_journal': {
      const rows = journalFacts(r);
      return <Entry title="Journal updated" state="Applied">
        {rows?.length ? <Facts rows={rows} label="Current journal" /> : <p>{rows ? 'The journal is empty.' : 'Journal details were not recorded.'}</p>}
      </Entry>;
    }
    default: {
      if (r.changes?.length || r.rolls?.length) {
        const label = /^[\w.-]{1,64}$/.test(r.tool) ? r.tool : 'Custom function';
        return <>
          {r.rolls?.map((roll, i) => <Roll key={`c-roll-${i}`} roll={roll} who="DM roll" />)}
          {r.changes?.map((s, i) => (
            <Entry key={`${s.sheetId}-${i}`} title={`${readableValue(s.name)} · ${label}`} state="Applied">
              {s.changes.length > 0 && <Changes sheet={s} />}
            </Entry>
          ))}
        </>;
      }
      return <Entry title="Unknown function" state="Recorded"><p>No readable outcome is available.</p></Entry>;
    }
  }
}

/** A refused call that the narrator then got right is part of the work, not a problem to report. */
export function correctedAttempts(receipts: readonly MechReceipt[]): Set<string> {
  return new Set(receipts.filter((r, i) => !r.ok && r.code !== 'late_call' && r.code !== 'duplicate'
    && receipts.slice(i + 1).some(next => next.ok && next.tool === r.tool)).map(r => r.id));
}

function OutcomeEntries({ receipts, rolls }: Props) {
  const corrected = correctedAttempts(receipts ?? []);
  return <>
    {rolls?.map((roll, i) => <Roll key={`player-${i}`} roll={roll} who="Player roll" />)}
    {receipts?.filter(r => !corrected.has(r.id)).map((r) => <Receipt key={r.id} receipt={r} />)}
    {corrected.size > 0 && <details className="outcome-fold">
      <summary>{corrected.size === 1 ? '1 earlier attempt, corrected' : `${corrected.size} earlier attempts, corrected`}</summary>
      {receipts?.filter(r => corrected.has(r.id)).map((r) => <Receipt key={r.id} receipt={r} />)}
    </details>}
  </>;
}

export function MechanicalOutcomes({ receipts, rolls }: Props) {
  if (!rolls?.length && !receipts?.length) return null;
  return <section className="mechanical-outcomes" aria-label="Mechanical outcomes">
    <h3 className="outcome-title"><span aria-hidden="true">✦</span> Mechanical outcomes</h3>
    <OutcomeEntries receipts={receipts} rolls={rolls} />
  </section>;
}

export const TurnOutcomes = memo(function TurnOutcomes({ receipts, rolls, activity }: Props & { activity?: LiveFunctionActivity }) {
  const results = activity?.staged ?? receipts;
  const calling = activity?.calling;
  if (!calling?.length && !results?.length && !rolls?.length) return null;
  const nameOf = (tool: string) => functions.get(tool) ?? 'Unknown function';
  return <details className="turn-disclosure turn-outcomes" aria-label="Mechanical outcomes">
    <summary>
      <span aria-hidden="true">✦</span> Mechanical outcomes
      {!!calling?.length && <span className="muted" role="status">· {calling.length === 1 ? nameOf(calling[0]!) : `${calling.length} calls`}…</span>}
    </summary>
    <div className="outcome-body" role={activity ? 'region' : undefined} aria-label={activity ? 'Function activity' : undefined}>
      {calling?.map((name, i) => <p key={i} className="hint">Calling function: {nameOf(name)}…</p>)}
      {!!activity?.staged.length && <p className="hint" role="status">Function results · not saved yet</p>}
      <OutcomeEntries receipts={results} rolls={rolls} />
    </div>
  </details>;
});
