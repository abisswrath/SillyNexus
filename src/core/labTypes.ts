/** Shared shapes and event builders for the Test lab (SN-019). Lab stories are unprotected and fully logged on the server. */
import type { RunRequest } from './runTurn.ts';
import type { Story, Turn } from './types.ts';
import { fmtSA, usdOf } from './spend.ts';
import { normalizeUsage } from './usage.ts';

export const LAB_FORMAT = 'sillynexus.lab';
export const LAB_PRIVACY_NOTE = "Lab stories have no password. They are stored readable on this server, and every request, reply, reasoning and function call is logged so you or an agent can analyze the session. Don't put anything here you want to keep private.";
export const LAB_BADGE_TIP = 'Lab story: not protected. Everything is logged on this server.';
export const LAB_STALE_NOTE = 'This lab story changed in another tab or device. Reload it.';
export const LAB_FULL_NOTE = 'Raw capture stopped: lab log is full.';

export type LabSource = 'ui' | 'cli' | 'server';

/** Sent beside a generate request. The server never forwards it upstream. */
export interface LabTag {
  storyId: string;
  turnId?: string;
  round?: number;
  purpose?: string;
}

export interface LabEvent {
  type: string;
  [key: string]: unknown;
}

export interface LabSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: number;
  bytes: number;
  logBytes: number;
  rawStopped?: boolean;
}

export type TurnKind = 'new' | 'opening' | 'retry' | 'retry+' | 'continue' | 'extend' | 'ooc';

export function turnStartEvent(turnId: string, kind: string, input: string | null): LabEvent {
  return { type: 'turn-start', turnId, kind, input };
}

/** One `round` event per request. */
export function roundEvents(turnId: string, requests: RunRequest[]): LabEvent[] {
  const out: LabEvent[] = [];
  requests.forEach((r, i) => {
    const res = r.response;
    const round = i + 1;
    const meta = { type: 'round', turnId, round, purpose: r.purpose ?? 'narration', model: r.body.model,
      ...(r.body.tool_choice ? { toolChoice: r.body.tool_choice } : {}), ...(r.mechanics ? { mechanics: r.mechanics } : {}) };
    if (!res.ok) out.push({ ...meta, error: res.error, ...(res.accounting ? { accounting: res.accounting } : {}) });
    else out.push({ ...meta, model: res.model ?? r.body.model, finishReason: res.finishReason, requestId: res.requestId,
      reasoning: res.reasoning ?? null, content: res.content, usage: normalizeUsage(res.usage, res.providerExtras),
      ...(res.toolCalls?.length ? { toolCalls: res.toolCalls } : {}) });
    for (const receipt of r.receipts ?? []) out.push({ type: 'tool', turnId, ...receipt, round });
  });
  return out;
}

/** The committed turn: narration and aggregates, with the spend this turn added (SA). */
export function commitEvent(turn: Turn, wallMs: number, spendUsd: number | null): LabEvent {
  return {
    type: 'turn-commit', turnId: turn.id, kind: turn.kind, input: turn.input, narration: turn.narration, reasoning: turn.reasoning, model: turn.model,
    rounds: turn.rounds, stats: turn.stats, usage: turn.usage, toolEvents: turn.toolEvents.length, spendSa: spendUsd === null ? null : fmtSA(spendUsd), turnCostSa: fmtSA(usdOf(turn.usage)), wallMs,
    ...(turn.receipts ? { version: turn.swipeIndex ?? 0, receipts: turn.receipts.length } : {}),
    ...(turn.playerRolls?.length ? { playerRolls: turn.playerRolls } : {}),
  };
}

export function errorEvent(turnId: string | undefined, message: string, detail?: string): LabEvent {
  return { type: 'error', ...(turnId ? { turnId } : {}), message, ...(detail ? { detail } : {}) };
}

export function actionEvent(name: string, detail?: Record<string, unknown>): LabEvent {
  return { type: 'action', name, ...(detail ?? {}) };
}

/** Top-level keys that differ between two plain objects. */
export function changedKeys(a: object, b: object): string[] {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]));
}

export const storyTurns = (s: Story): number => s.turns.length;
