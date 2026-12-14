import { encodePaste } from '../domain/keys';
import { ProtocolFailure, type ErrorCode, type WaitCondition } from '../domain/protocol';
import type { Screen } from '../emulator/screen';
import type { AgentStates, PublishedState } from './agents';

export interface PromptTarget {
  readonly hostPid: number;
  readonly id: number;
  readonly screen: Screen;
  readonly write: (data: string) => void;
}

export interface PromptOptions {
  readonly text: string;
  readonly wait: WaitCondition | undefined;
  readonly signal: AbortSignal;
}

// Herdr's delay between the pasted text and Enter, so the program has taken the paste in before it is submitted.
const submitDelayMs = 300;
// Herdr's prompt --wait: a submitted prompt must show working or blocked within this time.
const effectWindowMs = 5000;

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));
const refuse = (code: ErrorCode, message: string): ProtocolFailure => new ProtocolFailure({ code, message });

// Only an idle agent is prompted: a working one can open a permission dialog during the pause before Enter, and that
// Enter would accept the dialog.
function requireIdle({ agent, state, rule }: PublishedState, id: number): void {
  const pane = `pane ${String(id)}`;
  if (agent === null) throw refuse('agent_not_ready', `${pane} is not running a recognized agent`);
  if (state === 'blocked') throw refuse('agent_blocked', `${pane} is blocked (${rule}); read it and answer with send-keys`);
  if (state === 'working') throw refuse('agent_busy', `${pane} is working; wait for idle before prompting`);
  if (state === 'unknown') throw refuse('agent_not_ready', `${pane} has not reached a recognized state yet (${rule})`);
}

interface Turn {
  readonly target: PromptTarget;
  readonly submitted: PublishedState;
  readonly options: PromptOptions & { readonly wait: WaitCondition };
}

// A stale idle from before the prompt must not end the wait, so the prompt has to show working or blocked first; the
// answer is the first accepted state from that point on.
async function waitForTurn(agents: AgentStates, { target, submitted, options }: Turn): Promise<PublishedState> {
  const { until, timeoutMs } = options.wait;
  const deadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
  const remaining = (): number | undefined => (deadline === undefined ? undefined : Math.max(1, deadline - Date.now()));
  const effectTimeoutMs = Math.min(effectWindowMs, remaining() ?? effectWindowMs);
  const activity =
    submitted.state === 'working' || submitted.state === 'blocked'
      ? submitted
      : await agents.waitFor(target.hostPid, ['working', 'blocked'], { timeoutMs: effectTimeoutMs, signal: options.signal, afterSeq: submitted.seq }).catch((error: unknown) => {
          const overallTimeout = (remaining() ?? Number.POSITIVE_INFINITY) <= 1;
          if (!(error instanceof ProtocolFailure) || error.error.code !== 'timeout' || overallTimeout) throw error;
          throw refuse('agent_prompt_stalled', `the prompt showed no working or blocked state within ${String(effectWindowMs)} ms`);
        });
  return agents.waitFor(target.hostPid, until, { timeoutMs: remaining(), signal: options.signal, afterSeq: activity.seq - 1 });
}

export async function submitPrompt(agents: AgentStates, target: PromptTarget, options: PromptOptions): Promise<PublishedState> {
  const { hostPid, screen } = target;
  requireIdle(await screen.whenParsed(() => agents.read(hostPid, screen)), target.id);
  target.write(encodePaste(options.text, await screen.whenParsed(() => screen.bracketedPasteMode())));
  await pause(submitDelayMs);
  if (options.signal.aborted) throw refuse('cancelled', `the client disconnected before Enter; the text was typed into pane ${String(target.id)} but not submitted`);
  // The typed text is on the screen now and may quote a dialog, so only the agent's presence is checked again.
  if (agents.probeAgent(hostPid) === undefined) throw refuse('agent_exited', `the agent in pane ${String(target.id)} exited before Enter; the text was typed but not submitted`);
  target.write('\r');
  const submitted = agents.read(hostPid, screen);
  const wait = options.wait;
  return wait === undefined ? submitted : waitForTurn(agents, { target, submitted, options: { ...options, wait } });
}
