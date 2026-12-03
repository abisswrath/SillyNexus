import { useId } from 'react';
import type { AuthoredOpening } from '../core/types.ts';
import './OpeningChooser.css';

interface Props {
  title: string;
  premise: string;
  openings: readonly AuthoredOpening[];
  busy: boolean;
  generateDisabled: boolean;
  onChoose: (id: string) => void;
  onGenerate: () => void;
}

function excerpt(narration: string): string {
  const text = narration.trim();
  const start = text.match(/^.{1,240}/su)?.[0] ?? '';
  return start.length < text.length ? `${start.trimEnd()}…` : start;
}

export function OpeningChooser({ title, premise, openings, busy, generateDisabled, onChoose, onGenerate }: Props) {
  const id = useId();
  return (
    <section className="story-start opening-chooser" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      {premise && <p>{premise}</p>}
      <h3 id={`${id}-choices`}>Choose an opening</h3>
      <ul aria-labelledby={`${id}-choices`}>
        {openings.map((o) => (
          <li key={o.id}>
            <button type="button" className="opening-card" disabled={busy} onClick={() => onChoose(o.id)}
              aria-labelledby={`${id}-${o.id}`} aria-describedby={`${id}-${o.id}-excerpt`}>
              <strong id={`${id}-${o.id}`}>{o.title}</strong>
              <span className="opening-excerpt" id={`${id}-${o.id}-excerpt`}>{excerpt(o.narration)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="ghost" disabled={generateDisabled} onClick={onGenerate}>Generate an opening instead</button>
    </section>
  );
}
