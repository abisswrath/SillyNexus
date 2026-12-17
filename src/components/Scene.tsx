import { useEffect, useId, useState } from 'react';
import type { Background, Foreground, Scenery, SceneTime } from '../core/types.ts';
import { useMediaUrl } from './common.tsx';

const PALETTES: Record<SceneTime, { sky1: string; sky2: string; glow: string; water: string; far: string; near: string }> = {
  dusk: { sky1: '#1b2350', sky2: '#c4733f', glow: '#f2b255', water: '#15203f', far: '#18224a', near: '#0a1022' },
  night: { sky1: '#050918', sky2: '#16224a', glow: '#ffcf7a', water: '#0b1330', far: '#0e1736', near: '#050814' },
  dawn: { sky1: '#2c3a6e', sky2: '#e0a070', glow: '#ffd9a0', water: '#243158', far: '#2a3566', near: '#0f1630' },
  storm: { sky1: '#0b1020', sky2: '#2b3550', glow: '#9fb4e0', water: '#0d1428', far: '#141b30', near: '#070a15' },
};

function Backdrop({ scenery }: { scenery: Scenery }) {
  if (scenery === 'woods') {
    const trees = Array.from({ length: 16 }, (_, i) => i);
    return (
      <g>
        {trees.map((i) => (
          <path key={i} d={`M${i * 110 - 20} 520 L${i * 110 + 30} ${220 + (i % 4) * 40} L${i * 110 + 80} 520Z`} fill="var(--far)" opacity="0.9" />
        ))}
        {trees.map((i) => (
          <path key={'n' + i} d={`M${i * 120 + 40} 600 L${i * 120 + 100} ${300 + (i % 3) * 50} L${i * 120 + 160} 600Z`} fill="var(--near)" />
        ))}
      </g>
    );
  }
  if (scenery === 'rooftops') {
    return (
      <g>
        <path d="M0 420 L120 360 L240 420 L330 340 L460 420 L560 380 L700 430 L820 350 L960 430 L1100 370 L1240 430 L1380 360 L1600 430 V600 H0Z" fill="var(--far)" />
        <path d="M0 500 L200 450 L260 500 L420 440 L520 500 L760 460 L900 510 L1160 450 L1300 510 L1600 470 V600 H0Z" fill="var(--near)" />
        {[180, 520, 880, 1240].map((x) => (
          <rect key={x} x={x} y={400} width="14" height="60" fill="var(--near)" />
        ))}
      </g>
    );
  }
  if (scenery === 'hall') {
    return (
      <g>
        {[100, 420, 780, 1140, 1460].map((x) => (
          <g key={x}>
            <rect x={x} y={80} width="44" height="460" fill="var(--far)" />
            <path d={`M${x - 60} 120 Q${x + 22} 20 ${x + 104} 120`} fill="none" stroke="var(--far)" strokeWidth="18" />
          </g>
        ))}
        <rect x="0" y="520" width="1600" height="80" fill="var(--near)" />
      </g>
    );
  }
  return (
    <g>
      <path d="M0 380 L100 340 L180 380 L300 320 L420 380 L520 350 L640 390 V470 H0Z" fill="var(--far)" />
      <path d="M980 400 L1100 350 L1200 400 L1340 330 L1460 400 L1600 360 V470 H980Z" fill="var(--far)" />
      <rect x="0" y="470" width="1600" height="130" fill="var(--water)" />
      <g className="shimmer" stroke="var(--glow)" strokeOpacity="0.35" strokeWidth="2" strokeLinecap="round">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <path key={i} d={`M${600 + i * 70} ${490 + (i % 3) * 22} h${40 + (i % 2) * 30}`} />
        ))}
      </g>
      <path d="M0 520 H1600 V600 H0Z" fill="var(--near)" />
      {Array.from({ length: 18 }, (_, i) => (
        <rect key={i} x={i * 90 + 10} y={505} width="8" height="40" fill="var(--near)" />
      ))}
    </g>
  );
}

function BackgroundLayer({ media, on }: { media: string; on: boolean }) {
  const url = useMediaUrl(media || undefined);
  if (!url) return null;
  return <div className={`bg-layer${on ? ' on' : ''}`} style={{ backgroundImage: `url("${url}")` }} aria-hidden="true" />;
}

interface Layer<T> {
  id: string;
  value: T;
  on: boolean;
}

/** Keeps the previous value mounted briefly so changes crossfade; reduced motion is handled in CSS. */
function useCrossfade<T>(value: T | null, id: string): Layer<T>[] {
  const [layers, setLayers] = useState<Layer<T>[]>(() => (value ? [{ id, value, on: true }] : []));
  useEffect(() => {
    setLayers((cur) => {
      const next = cur.map((l) => (l.id === id ? l : { ...l, on: false }));
      if (value && !next.some((l) => l.id === id)) next.push({ id, value, on: false });
      return next;
    });
    const raf = requestAnimationFrame(() => setLayers((cur) => cur.map((l) => (l.id === id ? { ...l, on: true } : l))));
    const timer = window.setTimeout(() => setLayers((cur) => cur.filter((l) => l.on)), 900);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
    // The value only matters when its identity (label + media) changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return layers;
}

interface Figure {
  name: string;
  media?: string;
}

function StandIn({ fig, on }: { fig: Figure; on: boolean }) {
  const url = useMediaUrl(fig.media);
  return (
    <figure className={`standin${on ? ' on' : ''}`}>
      {url ? (
        <img src={url} alt={fig.name} draggable={false} />
      ) : (
        <svg className="silhouette" viewBox="-60 360 120 240" aria-hidden="true">
          <ellipse cx="0" cy="590" rx="46" ry="8" fill="#000" opacity="0.4" />
          <path d="M-34 590 Q-30 430 0 410 Q30 430 34 590Z" fill="var(--near)" stroke="var(--rim)" strokeWidth="2" strokeOpacity="0.8" />
          <circle cx="0" cy="388" r="22" fill="var(--near)" stroke="var(--rim)" strokeWidth="2" strokeOpacity="0.8" />
        </svg>
      )}
    </figure>
  );
}

interface SceneProps {
  scenery: Scenery;
  time: SceneTime;
  backgrounds?: Background[];
  foregrounds?: Foreground[];
  /** Label of the background image to show. */
  background?: string;
  /** A foreground label, "@figure" for the silhouette, or "". */
  foreground?: string;
  /** Display name for a silhouette the narrator introduced. */
  foregroundLabel?: string;
  onOpenForeground?: () => void;
  /** `ambient` sits behind the transcript; `full` is the complete 2:3 composition with its caption. */
  variant?: 'ambient' | 'full';
}

export function Scene({ scenery, time, backgrounds = [], foregrounds = [], background, foreground = '', foregroundLabel, onOpenForeground, variant = 'ambient' }: SceneProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const p = PALETTES[time];
  const style = { '--sky1': p.sky1, '--sky2': p.sky2, '--glow': p.glow, '--water': p.water, '--far': p.far, '--near': p.near, '--rim': 'hsl(270 80% 66%)' } as React.CSSProperties;
  const key = (s: string) => s.trim().toLowerCase();
  const activeBg = background ? backgrounds.find((b) => key(b.label) === key(background)) : undefined;
  const bgMedia = activeBg?.media ?? '';
  const fg = foreground === '@figure' ? undefined : foregrounds.find((f) => key(f.label) === key(foreground));
  const figure: Figure | null = foreground === '@figure'
    ? { name: foregroundLabel || 'Figure' }
    : fg
      ? { name: foregroundLabel || fg.character || fg.label, media: fg.media }
      : null;
  const figureId = figure ? `${foreground}|${figure.media ?? ''}` : '';
  const bgLayers = useCrossfade(bgMedia ? bgMedia : null, bgMedia);
  const figLayers = useCrossfade(figure, figureId);
  const stars = Array.from({ length: 28 }, (_, i) => ({ x: 580 + ((i * 211) % 440), y: (i * 97) % 260, d: (i % 7) * 0.5 }));
  const where = activeBg ? activeBg.label : scenery;
  const label = `Scene: ${where} at ${time}${figure ? `, foreground: ${figure.name}` : ''}`;
  const stage = (
    <div className="stage" style={style} data-time={time} data-variant={variant}>
      <div className="scene-viewport"><div className="scene-window" data-testid="scene-window">
        <svg viewBox="560 0 480 600" preserveAspectRatio="xMidYMid slice" role="img" aria-label={label}>
          <defs>
            <linearGradient id={`sky-${variant}-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--sky1)" />
              <stop offset="1" stopColor="var(--sky2)" />
            </linearGradient>
            <radialGradient id={`halo-${variant}-${uid}`}>
              <stop offset="0" stopColor="var(--glow)" stopOpacity="0.9" />
              <stop offset="1" stopColor="var(--glow)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect x="0" width="1600" height="600" fill={`url(#sky-${variant}-${uid})`} />
          {time !== 'dawn' && (
            <g fill="#fff4d8">
              {stars.map((s, i) => (
                <circle key={i} className="star" cx={s.x} cy={s.y + 10} r={i % 5 === 0 ? 2.2 : 1.3} style={{ animationDelay: `${s.d}s` }} opacity="0.7" />
              ))}
            </g>
          )}
          <g className="clouds" fill="var(--far)" opacity="0.55">
            <ellipse cx="700" cy="150" rx="150" ry="24" />
            <ellipse cx="930" cy="230" rx="130" ry="20" />
          </g>
          <g key={scenery} className="backdrop">
            <Backdrop scenery={scenery} />
          </g>
          <g className="lantern" transform="translate(900 180)">
            <circle r="120" fill={`url(#halo-${variant}-${uid})`} opacity="0.8" className="flicker" />
            <path d="M-18 -30 h36 l-6 60 h-24z" fill="var(--glow)" opacity="0.95" />
            <path d="M-24 -34 h48 M0 -52 v18 M-14 30 h28" stroke="#c4733f" strokeWidth="5" strokeLinecap="round" />
            <path d="M0 34 V320" stroke="var(--near)" strokeWidth="12" />
          </g>
          <path className="mist" d="M0 470 Q200 440 400 470 T800 470 T1200 470 T1600 470 V520 H0Z" fill="#9aa6c4" opacity="0.12" />
        </svg>
        {bgLayers.map((l) => <BackgroundLayer key={l.id} media={l.value} on={l.on} />)}
        <div className="vignette" aria-hidden="true" />
        <div className="standins">
          {figLayers.map((l) => <StandIn key={l.id} fig={l.value} on={l.on} />)}
        </div>
        {fg && onOpenForeground && (
          <button type="button" className="scene-gallery-target" aria-label={`Open ${fg.label} in Gallery`} title="Open foreground in Gallery" onClick={onOpenForeground} />
        )}
      </div></div>
      {(variant === 'full' || variant === 'ambient') && (
        <p className="scene-caption" aria-hidden={variant === 'ambient' ? true : undefined}>
          <span className="where">{where}</span>
          <span className="when">{time}</span>
          {figure && <span className="who">{figure.name}</span>}
        </p>
      )}
    </div>
  );
  if (variant === 'full') return stage;
  return (
    <>
      <div className="scene-fill" aria-hidden="true">
        {bgLayers.map((l) => <BackgroundLayer key={l.id} media={l.value} on={l.on} />)}
      </div>
      {stage}
    </>
  );
}
