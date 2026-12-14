import type { StateRequest, WaitRequest } from '../domain/protocol';
import type { AgentStates, PublishedState } from './agents';
import { capturedScreen, type PaneIoOptions } from './pane-io';
import { resolvePane } from './targets';

export interface AgentStatus {
  readonly id: number;
  readonly agent: string | null;
  readonly state: string;
  readonly rule: string;
}

export interface PaneAgents {
  state(request: StateRequest): Promise<AgentStatus>;
  wait(request: WaitRequest, signal: AbortSignal): Promise<AgentStatus>;
}

const statusOf = (id: number, { agent, state, rule }: PublishedState): AgentStatus => ({ id, agent, state, rule });

// The state is evaluated on request, so a call never answers with what the last tick saw before it.
export function createPaneAgents(io: PaneIoOptions, agents: AgentStates): PaneAgents {
  async function state(request: StateRequest): Promise<AgentStatus> {
    const target = await resolvePane(io.panes, request);
    return statusOf(target.id, agents.read(target.processId, await capturedScreen(io, target)));
  }

  async function wait(request: WaitRequest, signal: AbortSignal): Promise<AgentStatus> {
    const target = await resolvePane(io.panes, request);
    agents.read(target.processId, await capturedScreen(io, target));
    return statusOf(target.id, await agents.waitFor(target.processId, request.until, { timeoutMs: request.timeoutMs, signal, afterSeq: 0 }));
  }

  return { state, wait };
}
