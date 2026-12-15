import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { barColor, fold, iconForLabel, pctOf, rarityColor, type LineShape } from '../core/lines.ts';
import { parseMenuBlock, partialMenuText, type BuiltinMenuId, type CustomMenuTemplate } from '../core/menus.ts';
import { inline, type Run } from '../core/markdown.ts';
import { GameIcon } from './MenuIcons.tsx';
import './MenuCard.css';

const HERO_RE = /\b(dano|damage|curacion|curado|healing|heal)\b/;
const toneCls = (g: boolean | null) => (g === null ? 'sn-eq' : g ? 'sn-up' : 'sn-dn');

function InlineText({ text }: { text: string }) {
  if (!/[*_~`"“”]/.test(text)) return <>{text}</>;
  const list: Run[] = inline(text, 0, text.length, false);
  return (
    <>
      {list.map((r) => {
        const cls = [r.bold && 'strong', r.italic && 'italic', r.code && 'md-chip', r.strike && 'strike', r.dialogue && 'dialogue']
          .filter(Boolean)
          .join(' ');
        if (!cls) return <Fragment key={r.start}>{r.text}</Fragment>;
        const Tag = r.code ? 'code' : r.bold ? 'strong' : r.italic ? 'em' : r.strike ? 's' : 'span';
        return <Tag key={r.start} className={cls}>{r.text}</Tag>;
      })}
    </>
  );
}

function Bar({ label, pct, was }: { label: string; pct: number; was?: number }) {
  const fill = barColor(label, pct);
  const changed = was !== undefined && was !== pct;
  const hi = Math.max(0, Math.min(1, (changed ? Math.max(was!, pct) : pct) / 100));
  const lo = Math.max(0, Math.min(1, (changed ? Math.min(was!, pct) : pct) / 100));
  return (
    <span className="sn-bar" aria-hidden="true">
      {changed && <i className={was! > pct ? 'lost' : 'won'} style={{ transform: `scaleX(${hi})` }} />}
      <i style={{ transform: `scaleX(${lo})`, '--fill': fill } as CSSProperties} />
    </span>
  );
}

export function MenuRow({ row, base, animate = false }: { row: LineShape; base: BuiltinMenuId; animate?: boolean }): ReactNode {
  const anim = animate ? ' sn-row-enter' : '';
  switch (row.kind) {
    case 'gap':
      return <div className="sn-mgap" aria-hidden="true" />;
    case 'head':
      return <div className={`sn-mhd${anim}`}>{row.text}</div>;
    case 'list':
      return (
        <div className={`sn-mli${anim}`}>
          <span className="sn-mli-bul" aria-hidden="true">{row.bullet ?? '•'}</span>
          <span className="sn-mli-txt"><InlineText text={row.rawText ?? row.text} /></span>
        </div>
      );
    case 'text':
      return <div className={`sn-mtx${row.bold ? ' b' : ''}${anim}`}><InlineText text={row.rawText ?? row.text} /></div>;
    case 'cells':
      return (
        <div className={`sn-mcells${anim}`}>
          {row.cells.map((c, idx) => <Fragment key={idx}><MenuRow row={c} base={base} /></Fragment>)}
        </div>
      );
    case 'between':
      return (
        <div className={`sn-who${anim}`}>
          <b>{row.a}</b>
          <GameIcon name="arrow" />
          <b>{row.b}</b>
        </div>
      );
    case 'check':
      return (
        <div className={`sn-mr sn-check${row.done ? ' sn-done' : ''}${anim}`}>
          <span className="sn-box" aria-hidden="true">{row.done && <GameIcon name="check" className="" />}</span>
          <span className="sn-x"><InlineText text={row.text} /></span>
          <span className="sr">{row.done ? ' (done)' : ' (pending)'}</span>
        </div>
      );
    case 'item': {
      const rar = row.tag ? rarityColor(row.tag) : undefined;
      if (row.note && base === 'shop') {
        const [price, ...more] = row.note.split(/\s+[-–—]\s+/);
        return (
          <div className={`sn-mr sn-it${anim}`}>
            {row.tag && <span className="sn-rar" style={{ '--rar': rar } as CSSProperties}>{row.tag}</span>}
            <span className="sn-n">
              {row.name}
              {row.qty !== null && row.qty !== 1 && <span className="sn-q">{` ×${row.qty}`}</span>}
            </span>
            <span className="sn-price">{price}</span>
            {more.length > 0 && <span className="sn-more">{more.join(' - ')}</span>}
          </div>
        );
      }
      return (
        <div className={`sn-mr sn-it${anim}`}>
          {row.tag && <span className="sn-rar" style={{ '--rar': rar } as CSSProperties}>{row.tag}</span>}
          <span className="sn-n">
            {row.name}
            {row.qty !== null && row.qty !== 1 && <span className="sn-q">{` ×${row.qty}`}</span>}
          </span>
          {row.note && <span className="sn-note">{row.note}</span>}
        </div>
      );
    }
    case 'gauge': {
      const p = pctOf(row.value, row.max);
      return (
        <div className={`sn-mr sn-gauge${anim}`}>
          <GameIcon name={iconForLabel(row.label)} />
          <span className="sn-l">{row.label}</span>
          <Bar label={row.label} pct={p} />
          <span className="sn-v">{`${row.value}/${row.max}`}</span>
          {row.note && <span className="sn-subnote">{row.note}</span>}
        </div>
      );
    }
    case 'change': {
      const u = row.unit ? ` ${row.unit}` : '';
      const dir = row.diff.startsWith('−') ? 'down' : 'up';
      const aria = `${row.label} from ${row.from} to ${row.to}${row.max ? ` of ${row.max}` : ''}${u}, ${dir} ${row.diff.replace(/^[+−]/, '')}`;
      return (
        <div className={`sn-mr sn-change${anim}`} aria-label={aria}>
          <GameIcon name={iconForLabel(row.label)} />
          <span className="sn-l">{row.label}</span>
          {row.max ? <Bar label={row.label} pct={pctOf(row.to, row.max)} was={pctOf(row.from, row.max)} /> : <span className="sn-g" />}
          <span className="sn-old">{`${row.from} →`}</span>
          <span className={toneCls(row.good)}>{`${row.to}${row.max ? `/${row.max}` : ''}${u}`}</span>
          <span className={`sn-diff ${toneCls(row.good)}`}>{`(${row.diff})`}</span>
          {row.note && <span className="sn-subnote">{row.note}</span>}
        </div>
      );
    }
    case 'textChange':
      return (
        <div className={`sn-mr${anim}`}>
          <GameIcon name={iconForLabel(row.label)} />
          {row.label && <span className="sn-l">{row.label}</span>}
          <span className="sn-g" />
          <span className="sn-old">{`${row.from} →`}</span>
          <span className="sn-eq">{row.to}</span>
        </div>
      );
    case 'gain':
      return (
        <div className={`sn-mr${anim}`}>
          <GameIcon name={iconForLabel(row.label)} />
          <span className="sn-l">{row.label}</span>
          <span className="sn-g" />
          <span className={`sn-diff ${toneCls(row.good)}`}>{row.diff}</span>
          {row.note && <span className="sn-note">{row.note}</span>}
        </div>
      );
    case 'key':
    case 'stat': {
      const hero = row.kind === 'key' && HERO_RE.test(fold(row.label)) && ['attack', 'defense', 'skill', 'effect'].includes(base);
      return (
        <div className={`sn-mr sn-key${hero ? ' sn-hero' : ''}${anim}`}>
          <GameIcon name={iconForLabel(row.label)} />
          <span className="sn-l">{row.label}</span>
          <span className="sn-v"><InlineText text={row.kind === 'key' ? (row.rawValue ?? row.value) : row.value} /></span>
        </div>
      );
    }
  }
}

export function MenuCard({
  raw,
  custom,
  enter = false,
  partial = false,
}: {
  raw: string;
  custom?: readonly CustomMenuTemplate[];
  enter?: boolean;
  partial?: boolean;
}) {
  const source = partial ? partialMenuText(raw) : raw;
  if (!source.trim()) return null;
  const parsed = parseMenuBlock(source, custom);
  if (!parsed) return null;
  if (!parsed.title && !parsed.named && parsed.rows.length === 0) return null;

  const style: CSSProperties = {
    '--tone': parsed.color,
    ...(parsed.rarityColor ? { '--rar': parsed.rarityColor } : {}),
  } as CSSProperties;

  return (
    <section
      className={`md-panel sn-menu t-${parsed.base}${parsed.tone ? ` tone-${parsed.tone}` : ''}${enter ? ' md-enter' : ''}`}
      style={style}
      role="group"
      aria-label={parsed.title || parsed.label}
    >
      {(parsed.title || parsed.named) && (
        <header className="sn-mh">
          <span className="sn-seal" aria-hidden="true"><GameIcon name={parsed.icon} className="" /></span>
          <span className="sn-title">{parsed.title || parsed.label}</span>
          {parsed.named && parsed.title && fold(parsed.title) !== fold(parsed.label) && parsed.base !== 'generic' && (
            <span className="sn-kind">{parsed.base === 'notice' ? 'System' : parsed.label}</span>
          )}
          {parsed.pills.map((pill, i) => <span key={i} className="sn-pill">{pill}</span>)}
        </header>
      )}
      {parsed.rows.length > 0 && (
        <div className="sn-mb">
          {parsed.rows.map((row, idx) => (
            <MenuRow key={idx} row={row} base={parsed.base} animate={partial && idx === parsed.rows.length - 1} />
          ))}
        </div>
      )}
    </section>
  );
}
