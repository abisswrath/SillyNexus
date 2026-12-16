import type { CSSProperties } from 'react';
import type { ReadingColors, ReadingThemePreset } from './types.ts';

export interface ResolvedReadingPalette {
  preset: ReadingThemePreset;
  label: string;
  narration: string;
  dialogue: string;
  thoughts: string;
  bold: string;
  backdropTint: string;
}

export const READING_PRESETS: Record<ReadingThemePreset, ResolvedReadingPalette> = {
  classic: {
    preset: 'classic',
    label: 'Classic Lilac',
    narration: '#f3f1fc',
    dialogue: '#f2c08d',
    thoughts: '#c8cff0',
    bold: '#ffffff',
    backdropTint: '#0a0d19',
  },
  ember: {
    preset: 'ember',
    label: 'Ember',
    narration: '#f5efe6',
    dialogue: '#f5a65b',
    thoughts: '#d8b4a0',
    bold: '#ffd8a8',
    backdropTint: '#140d0a',
  },
  moonlight: {
    preset: 'moonlight',
    label: 'Moonlight',
    narration: '#e8eefc',
    dialogue: '#8ecae6',
    thoughts: '#b5c4e8',
    bold: '#c8e7ff',
    backdropTint: '#070c18',
  },
  monochrome: {
    preset: 'monochrome',
    label: 'Monochrome',
    narration: '#ededed',
    dialogue: '#d4d4d4',
    thoughts: '#a8a8a8',
    bold: '#ffffff',
    backdropTint: '#0c0c0e',
  },
};

export const READING_PRESET_LIST: readonly ResolvedReadingPalette[] = [
  READING_PRESETS.classic,
  READING_PRESETS.ember,
  READING_PRESETS.moonlight,
  READING_PRESETS.monochrome,
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function cleanHexColor(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

export function isReadingPreset(v: unknown): v is ReadingThemePreset {
  return v === 'classic' || v === 'ember' || v === 'moonlight' || v === 'monochrome';
}

export function parseReadingColors(raw: unknown): ReadingColors | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const preset: ReadingThemePreset = isReadingPreset(r.preset) ? r.preset : 'classic';
  const narration = cleanHexColor(r.narration);
  const dialogue = cleanHexColor(r.dialogue);
  const thoughts = cleanHexColor(r.thoughts);
  const bold = cleanHexColor(r.bold);
  const backdropTint = cleanHexColor(r.backdropTint);
  if (preset === 'classic' && !narration && !dialogue && !thoughts && !bold && !backdropTint) {
    return undefined;
  }
  return {
    preset,
    ...(narration ? { narration } : {}),
    ...(dialogue ? { dialogue } : {}),
    ...(thoughts ? { thoughts } : {}),
    ...(bold ? { bold } : {}),
    ...(backdropTint ? { backdropTint } : {}),
  };
}

export function resolveReadingPalette(colors?: ReadingColors): ResolvedReadingPalette {
  const base = READING_PRESETS[colors?.preset ?? 'classic'] ?? READING_PRESETS.classic;
  return {
    preset: base.preset,
    label: base.label,
    narration: cleanHexColor(colors?.narration) ?? base.narration,
    dialogue: cleanHexColor(colors?.dialogue) ?? base.dialogue,
    thoughts: cleanHexColor(colors?.thoughts) ?? base.thoughts,
    bold: cleanHexColor(colors?.bold) ?? base.bold,
    backdropTint: cleanHexColor(colors?.backdropTint) ?? base.backdropTint,
  };
}

/** Converts optional ReadingColors into CSS custom properties applied to the reader root. */
export function readingColorVars(colors?: ReadingColors): CSSProperties {
  if (!colors) return {};
  const p = resolveReadingPalette(colors);
  return {
    '--read-narration': p.narration,
    '--dialogue': p.dialogue,
    '--read-thoughts': p.thoughts,
    '--read-bold': p.bold,
    '--read-tint': p.backdropTint,
  } as CSSProperties;
}
