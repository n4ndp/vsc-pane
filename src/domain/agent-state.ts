import type { AgentState, Classification } from './detection';

export interface AgentReading {
  readonly agent: string | null;
  readonly state: AgentState;
  readonly rule: string;
}

interface PendingIdle {
  readonly since: number;
  confirmations: number;
}

// What the tracker remembers about the agent of one pane between evaluations.
export interface AgentTrack {
  agent: string | undefined;
  agentSince: number;
  misses: number;
  pendingIdle: PendingIdle | undefined;
  onAlternateScreen: boolean;
  leftAlternateScreenAt: number | undefined;
}

// What the pane's screen shows at one evaluation: whether a full-screen program holds it, and how a manifest reads it.
export interface ScreenView {
  readonly alternateScreen: boolean;
  readonly classify: (agent: string) => Classification;
}

// Herdr's timings (src/pane.rs and src/pane/agent_detection.rs).
export const startupGraceMs = 3000;
const agentMissConfirmations = 6;
const idleHoldConfirmations = 3;
const idleHoldCapMs = 700;
// agy leaves its alternate screen as it exits and stays the foreground job until six misses confirm the exit, about a
// second in VS Code; a longer stay on the normal screen is agy drawing inline, as it does after its splash or a dialog.
export const alternateScreenExitHoldMs = 3000;

export const noAgent: AgentReading = { agent: null, state: 'unknown', rule: 'no_agent' };

export const newTrack = (now: number): AgentTrack => ({ agent: undefined, agentSince: now, misses: 0, pendingIdle: undefined, onAlternateScreen: false, leftAlternateScreenAt: undefined });

export interface AgentProbe {
  readonly agent: string | undefined;
  readonly shellExited: boolean;
}

// Answers whether the agent changed, so the caller drops the title and progress the previous program reported.
// A brief change of the foreground job is not an exit: the agent is gone after consecutive misses or with the shell.
export function trackAgent(track: AgentTrack, probe: AgentProbe, now: number): boolean {
  if (probe.agent !== undefined) {
    track.misses = 0;
    if (probe.agent === track.agent) return false;
    Object.assign(track, { agent: probe.agent, agentSince: now, pendingIdle: undefined, onAlternateScreen: false, leftAlternateScreenAt: undefined });
    return true;
  }
  if (track.agent === undefined) return false;
  track.misses += 1;
  if (!probe.shellExited && track.misses < agentMissConfirmations) return false;
  Object.assign(track, { agent: undefined, agentSince: now, misses: 0, pendingIdle: undefined, onAlternateScreen: false, leftAlternateScreenAt: undefined });
  return true;
}

// One evaluation of a pane: what is tracked, the state last published, and the time it happens at.
export interface Evaluation {
  readonly track: AgentTrack;
  readonly published: AgentReading;
  readonly now: number;
}

const isPlainIdle = (next: Classification): boolean => next.state === 'idle' && !next.visibleIdle && !next.visibleBlocker;

const isWorkingToPlainIdle = ({ track, published }: Evaluation, next: Classification): boolean => published.agent === track.agent && published.state === 'working' && isPlainIdle(next);

// Herdr's should_hold_working_to_idle: a working agent that shows plain idle is held from the first sighting until
// three more evaluations or 700 ms, so a pause between two outputs of one turn does not read as the turn's end.
function holdsIdle(evaluation: Evaluation, next: Classification): boolean {
  const { track, now } = evaluation;
  const pending = track.pendingIdle;
  if (!isWorkingToPlainIdle(evaluation, next)) {
    track.pendingIdle = undefined;
    return false;
  }
  if (pending === undefined) {
    track.pendingIdle = { since: now, confirmations: 0 };
    return true;
  }
  pending.confirmations += 1;
  if (now - pending.since < idleHoldCapMs && pending.confirmations < idleHoldConfirmations) return true;
  track.pendingIdle = undefined;
  return false;
}

// While the agent is missing from the foreground its screen may already be the shell's, so nothing is read (Herdr skips
// a job in the background).
const missingFromForeground = (track: AgentTrack): boolean => track.misses > 0;

function noteScreen(track: AgentTrack, view: ScreenView, now: number): void {
  if (view.alternateScreen) {
    track.onAlternateScreen = true;
    track.leftAlternateScreenAt = undefined;
    return;
  }
  if (!track.onAlternateScreen) return;
  track.onAlternateScreen = false;
  track.leftAlternateScreenAt = now;
}

const withinExitHold = (track: AgentTrack, now: number): boolean => track.leftAlternateScreenAt !== undefined && now - track.leftAlternateScreenAt < alternateScreenExitHoldMs;

// Right after the agent leaves the alternate screen, a plain idle on the normal screen is the shell's earlier output of
// an exiting agent; a dialog or work found there is still the agent's.
const readsShellScreen = ({ track, now }: Evaluation, view: ScreenView, next: Classification): boolean => withinExitHold(track, now) && !view.alternateScreen && isPlainIdle(next);

// Nothing is classified while a new agent starts either, because its screen may still show the previous program.
export function readAgent(evaluation: Evaluation, view: ScreenView): AgentReading {
  const { track, published, now } = evaluation;
  const agent = track.agent;
  if (agent === undefined) return noAgent;
  noteScreen(track, view, now);
  if (missingFromForeground(track)) {
    track.pendingIdle = undefined;
    return published;
  }
  if (now - track.agentSince < startupGraceMs) {
    track.pendingIdle = undefined;
    return { agent, state: 'unknown', rule: 'startup_grace' };
  }
  const next = view.classify(agent);
  if (next.skipStateUpdate || readsShellScreen(evaluation, view, next)) {
    track.pendingIdle = undefined;
    return published.agent === agent ? published : { agent, state: 'unknown', rule: next.rule };
  }
  return holdsIdle(evaluation, next) ? published : { agent, state: next.state, rule: next.rule };
}

// Whether the next tick must evaluate even if the screen did not change: a held idle, a pending miss, the startup grace,
// the exit window after the alternate screen and their ends all depend on time passing.
export const evaluatesEveryTick = ({ track, published, now }: Evaluation): boolean =>
  track.pendingIdle !== undefined ||
  track.misses > 0 ||
  published.rule === 'startup_grace' ||
  (track.agent !== undefined && now - track.agentSince < startupGraceMs) ||
  withinExitHold(track, now);
