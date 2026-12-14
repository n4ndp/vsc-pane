import { identifyAgent, type AgentNaming } from '../domain/agent-process';
import { evaluatesEveryTick, newTrack, noAgent, readAgent, trackAgent, type AgentProbe, type AgentReading, type AgentTrack, type ScreenView } from '../domain/agent-state';
import { classify, manifestNamed, type AgentState, type CompiledManifest } from '../domain/detection';
import { ProtocolFailure } from '../domain/protocol';
import type { Screen } from '../emulator/screen';
import { foregroundJob, isProcessAlive } from '../platform/processes';
import type { ScreenRegistry } from './screens';

export interface PublishedState extends AgentReading {
  readonly seq: number;
}

export interface WaitOptions {
  readonly timeoutMs: number | undefined;
  readonly signal: AbortSignal;
  // Only a state published after this one counts, so a state seen before a prompt cannot end the wait for its answer.
  readonly afterSeq: number;
}

export interface AgentStates {
  read(hostPid: number, screen: Screen): PublishedState;
  // Identifies the agent in the pane's foreground job now, without the misses the published state waits for.
  probeAgent(hostPid: number): string | undefined;
  waitFor(hostPid: number, accepted: readonly AgentState[], options: WaitOptions): Promise<PublishedState>;
  forget(hostPid: number): void;
  dispose(): void;
}

export interface AgentStatesOptions {
  readonly screens: ScreenRegistry;
  readonly shellOf: (hostPid: number) => number;
  readonly manifests: readonly CompiledManifest[];
  readonly naming: AgentNaming;
}

interface Waiter {
  observe(published: PublishedState): void;
  close(): void;
}

interface Entry {
  readonly track: AgentTrack;
  published: PublishedState;
  version: number;
  probedAt: number;
  readonly waiters: Set<Waiter>;
}

const tickMs = 100;
// An unchanged screen is still probed this often, so an agent that exits or starts without output is noticed.
const probeMs = 500;

const sameReading = (first: AgentReading, second: AgentReading): boolean => first.agent === second.agent && first.state === second.state && first.rule === second.rule;

export function createAgentStates({ screens, shellOf, manifests, naming }: AgentStatesOptions): AgentStates {
  const entries = new Map<number, Entry>();
  let sequence = 0;

  const entryOf = (hostPid: number): Entry => {
    const existing = entries.get(hostPid);
    if (existing !== undefined) return existing;
    const entry: Entry = { track: newTrack(Date.now()), published: { ...noAgent, seq: 0 }, version: -1, probedAt: 0, waiters: new Set() };
    entries.set(hostPid, entry);
    return entry;
  };

  function probe(hostPid: number): AgentProbe {
    const shellPid = shellOf(hostPid);
    if (!isProcessAlive(shellPid)) return { agent: undefined, shellExited: true };
    const job = foregroundJob(shellPid);
    return { agent: job === undefined ? undefined : identifyAgent(job, naming), shellExited: false };
  }

  const viewOf = (screen: Screen): ScreenView => ({
    alternateScreen: screen.alternateScreen(),
    classify: (agent) => {
      const manifest = manifestNamed(manifests, agent);
      if (manifest === undefined) throw new Error(`no manifest for agent ${agent}`);
      return classify(manifest, screen.detectionInput());
    },
  });

  function read(hostPid: number, screen: Screen): PublishedState {
    const now = Date.now();
    const entry = entryOf(hostPid);
    if (trackAgent(entry.track, probe(hostPid), now)) screen.clearAgentEvidence();
    Object.assign(entry, { version: screen.contentVersion(), probedAt: now });
    const reading = readAgent({ track: entry.track, published: entry.published, now }, viewOf(screen));
    if (sameReading(reading, entry.published)) return entry.published;
    sequence += 1;
    entry.published = { agent: reading.agent, state: reading.state, rule: reading.rule, seq: sequence };
    const published = entry.published;
    entry.waiters.forEach((waiter) => {
      waiter.observe(published);
    });
    return published;
  }

  // Like Herdr, a pane is evaluated only when its screen changed or time matters to its state.
  function tick(): void {
    const now = Date.now();
    for (const hostPid of screens.capturedHosts()) {
      const screen = screens.screenOf(hostPid);
      const entry = entryOf(hostPid);
      const due = screen !== undefined && (entry.version !== screen.contentVersion() || evaluatesEveryTick({ track: entry.track, published: entry.published, now }) || now - entry.probedAt >= probeMs);
      if (due) read(hostPid, screen);
    }
  }

  function waitFor(hostPid: number, accepted: readonly AgentState[], { timeoutMs, signal, afterSeq }: WaitOptions): Promise<PublishedState> {
    const entry = entryOf(hostPid);
    return new Promise((resolve, reject) => {
      let agentSeen = false;
      const finish = (settle: () => void): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        entry.waiters.delete(waiter);
        settle();
      };
      const fail = (code: 'agent_exited' | 'pane_closed' | 'cancelled' | 'timeout', message: string): void => {
        finish(() => {
          reject(new ProtocolFailure({ code, message }));
        });
      };
      const waiter: Waiter = {
        observe: (published) => {
          if (published.seq > afterSeq && published.agent !== null && accepted.includes(published.state)) {
            finish(() => {
              resolve(published);
            });
          } else if (agentSeen && published.agent === null) fail('agent_exited', 'the agent exited before reaching the expected state');
          agentSeen ||= published.agent !== null;
        },
        close: () => {
          fail('pane_closed', 'the pane was closed while waiting');
        },
      };
      const cancel = (): void => {
        fail('cancelled', 'the client disconnected');
      };
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
        fail('timeout', `timed out after ${String(timeoutMs)} ms; last state ${JSON.stringify(entry.published)}`);
      }, timeoutMs);
      signal.addEventListener('abort', cancel);
      entry.waiters.add(waiter);
      if (signal.aborted) cancel();
      else waiter.observe(entry.published);
    });
  }

  const ticker = setInterval(tick, tickMs);

  return {
    read,
    probeAgent: (hostPid) => probe(hostPid).agent,
    waitFor,
    forget(hostPid) {
      entries.get(hostPid)?.waiters.forEach((waiter) => {
        waiter.close();
      });
      entries.delete(hostPid);
    },
    dispose() {
      clearInterval(ticker);
    },
  };
}
