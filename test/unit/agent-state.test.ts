import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { alternateScreenExitHoldMs, evaluatesEveryTick, newTrack, noAgent, readAgent, startupGraceMs, trackAgent, type AgentReading, type AgentTrack, type ScreenView } from '../../src/domain/agent-state';
import type { AgentState, Classification } from '../../src/domain/detection';

const seen = (state: AgentState, rule: string = state, flags: Partial<Classification> = {}): ScreenView => ({
  alternateScreen: false,
  classify: () => ({ state, rule, visibleIdle: false, visibleBlocker: false, skipStateUpdate: false, ...flags }),
});
const onAlternateScreen = (view: ScreenView): ScreenView => ({ ...view, alternateScreen: true });

function trackedAgent(agent: string, since: number): AgentTrack {
  const track = newTrack(since);
  trackAgent(track, { agent, shellExited: false }, since);
  return track;
}

const afterGrace = startupGraceMs + 1;
const working: AgentReading = { agent: 'claude', state: 'working', rule: 'live_turn_working' };

describe('trackAgent', () => {
  it('reports a new or replaced agent and ignores the same one', () => {
    const track = newTrack(0);
    assert.equal(trackAgent(track, { agent: 'claude', shellExited: false }, 10), true);
    assert.equal(trackAgent(track, { agent: 'claude', shellExited: false }, 20), false);
    assert.equal(trackAgent(track, { agent: 'agy', shellExited: false }, 30), true);
    assert.equal(track.agentSince, 30);
  });

  it('keeps the agent through five misses and drops it at the sixth', () => {
    const track = trackedAgent('claude', 0);
    for (let miss = 1; miss <= 5; miss += 1) assert.equal(trackAgent(track, { agent: undefined, shellExited: false }, miss), false);
    assert.equal(track.agent, 'claude');
    assert.equal(trackAgent(track, { agent: undefined, shellExited: false }, 6), true);
    assert.equal(track.agent, undefined);
  });

  it('drops the agent at once when the shell exits, and a sighting resets the misses', () => {
    const track = trackedAgent('claude', 0);
    trackAgent(track, { agent: undefined, shellExited: false }, 1);
    trackAgent(track, { agent: 'claude', shellExited: false }, 2);
    assert.equal(track.misses, 0);
    assert.equal(trackAgent(track, { agent: undefined, shellExited: true }, 3), true);
  });
});

describe('readAgent', () => {
  it('reads no agent, then unknown while a new agent starts', () => {
    assert.deepEqual(readAgent({ track: newTrack(0), published: noAgent, now: 0 }, seen('idle')), noAgent);
    assert.deepEqual(readAgent({ track: trackedAgent('claude', 0), published: noAgent, now: startupGraceMs - 1 }, seen('idle')), { agent: 'claude', state: 'unknown', rule: 'startup_grace' });
    assert.deepEqual(readAgent({ track: trackedAgent('claude', 0), published: noAgent, now: afterGrace }, seen('blocked', 'trust')), { agent: 'claude', state: 'blocked', rule: 'trust' });
  });

  it('keeps the published state when the matched rule skips updates', () => {
    const track = trackedAgent('claude', 0);
    assert.equal(readAgent({ track, published: working, now: afterGrace }, seen('unknown', 'viewer', { skipStateUpdate: true })), working);
    assert.deepEqual(readAgent({ track, published: noAgent, now: afterGrace }, seen('unknown', 'viewer', { skipStateUpdate: true })), { agent: 'claude', state: 'unknown', rule: 'viewer' });
  });

  it('holds working through plain idle for three more evaluations', () => {
    const track = trackedAgent('claude', 0);
    const evaluate = (now: number): AgentReading => readAgent({ track, published: working, now }, seen('idle'));
    assert.equal(evaluate(afterGrace), working);
    assert.equal(evaluate(afterGrace + 100), working);
    assert.equal(evaluate(afterGrace + 200), working);
    assert.equal(evaluate(afterGrace + 300).state, 'idle');
  });

  it('releases a held idle after 700 ms even without three evaluations', () => {
    const track = trackedAgent('claude', 0);
    assert.equal(readAgent({ track, published: working, now: afterGrace }, seen('idle')), working);
    assert.equal(readAgent({ track, published: working, now: afterGrace + 700 }, seen('idle')).state, 'idle');
  });

  it('does not hold an idle the screen shows plainly, nor a plain idle that follows idle', () => {
    const track = trackedAgent('claude', 0);
    assert.equal(readAgent({ track, published: working, now: afterGrace }, seen('idle', 'live_prompt_box', { visibleIdle: true })).state, 'idle');
    const idle: AgentReading = { agent: 'claude', state: 'idle', rule: 'live_prompt_box' };
    assert.equal(readAgent({ track, published: idle, now: afterGrace }, seen('idle')).rule, 'idle');
  });

  it('drops a held idle when the agent works again', () => {
    const track = trackedAgent('claude', 0);
    readAgent({ track, published: working, now: afterGrace }, seen('idle'));
    assert.equal(readAgent({ track, published: working, now: afterGrace + 100 }, seen('working')).state, 'working');
    assert.equal(track.pendingIdle, undefined);
  });
});

describe('readAgent while the agent is missing from the foreground', () => {
  it('keeps the published state instead of reading a screen the agent no longer draws', () => {
    const track = trackedAgent('agy', 0);
    const trustDialog: AgentReading = { agent: 'agy', state: 'blocked', rule: 'trust_prompt' };
    trackAgent(track, { agent: undefined, shellExited: false }, afterGrace);
    assert.equal(readAgent({ track, published: trustDialog, now: afterGrace }, seen('idle', 'default_known_agent_idle')), trustDialog);
    assert.equal(track.pendingIdle, undefined);
  });
});

describe('readAgent when a full-screen agent leaves the alternate screen', () => {
  // agy leaves its alternate screen as it exits and stays the foreground job a moment longer; the screen then shows
  // what the shell printed before it, which no agent rule describes.
  it('keeps the published state once the agent drew on the alternate screen and the normal screen is back', () => {
    const track = trackedAgent('agy', 0);
    const dialog: AgentReading = { agent: 'agy', state: 'blocked', rule: 'trust_prompt' };
    assert.deepEqual(readAgent({ track, published: noAgent, now: afterGrace }, onAlternateScreen(seen('blocked', 'trust_prompt'))), dialog);
    assert.equal(readAgent({ track, published: dialog, now: afterGrace + 100 }, seen('idle')), dialog);
  });

  it('still reads a dialog or work the agent shows on the normal screen', () => {
    const track = trackedAgent('agy', 0);
    const idle: AgentReading = { agent: 'agy', state: 'idle', rule: 'default_known_agent_idle' };
    readAgent({ track, published: noAgent, now: afterGrace }, onAlternateScreen(seen('idle', 'default_known_agent_idle')));
    assert.deepEqual(readAgent({ track, published: idle, now: afterGrace + 100 }, seen('blocked', 'question_prompt')), { agent: 'agy', state: 'blocked', rule: 'question_prompt' });
    assert.deepEqual(readAgent({ track, published: idle, now: afterGrace + 200 }, seen('working', 'spinner_working')), { agent: 'agy', state: 'working', rule: 'spinner_working' });
  });

  it('reads the normal screen of an agent that never drew on the alternate screen', () => {
    const track = trackedAgent('claude', 0);
    assert.equal(readAgent({ track, published: working, now: afterGrace }, seen('idle', 'live_prompt_box', { visibleIdle: true })).state, 'idle');
  });

  // agy 1.5.31 draws inline on the normal screen and uses the alternate screen only for its splash, the trust dialog and
  // panels such as /help, so a normal screen that lasts past the exit window is the agent's own.
  it('reads the normal screen again once the agent stays off the alternate screen past the exit window', () => {
    const track = trackedAgent('agy', 0);
    const dialog: AgentReading = { agent: 'agy', state: 'blocked', rule: 'trust_prompt' };
    readAgent({ track, published: noAgent, now: afterGrace }, onAlternateScreen(seen('blocked', 'trust_prompt')));
    const left = afterGrace + 100;
    assert.equal(readAgent({ track, published: dialog, now: left }, seen('idle')), dialog);
    assert.deepEqual(readAgent({ track, published: dialog, now: left + alternateScreenExitHoldMs }, seen('idle')), { agent: 'agy', state: 'idle', rule: 'idle' });
  });

  it('lets a turn on the normal screen end after the agent left the alternate screen', () => {
    const track = trackedAgent('agy', 0);
    readAgent({ track, published: noAgent, now: afterGrace }, onAlternateScreen(seen('idle')));
    const turn = afterGrace + 100 + alternateScreenExitHoldMs;
    readAgent({ track, published: noAgent, now: afterGrace + 100 }, seen('idle'));
    const agyWorking: AgentReading = { agent: 'agy', state: 'working', rule: 'spinner_working' };
    assert.deepEqual(readAgent({ track, published: noAgent, now: turn }, seen('working', 'spinner_working')), agyWorking);
    assert.equal(readAgent({ track, published: agyWorking, now: turn + 100 }, seen('idle')), agyWorking);
    assert.equal(readAgent({ track, published: agyWorking, now: turn + 800 }, seen('idle')).state, 'idle');
  });

  it('forgets the alternate screen when the agent is replaced', () => {
    const track = trackedAgent('agy', 0);
    readAgent({ track, published: noAgent, now: afterGrace }, onAlternateScreen(seen('blocked')));
    trackAgent(track, { agent: 'claude', shellExited: false }, afterGrace);
    assert.equal(readAgent({ track, published: noAgent, now: afterGrace * 2 + 1 }, seen('idle')).state, 'idle');
  });
});

describe('evaluatesEveryTick', () => {
  it('asks for evaluation while time decides the state', () => {
    assert.equal(evaluatesEveryTick({ track: newTrack(0), published: noAgent, now: 0 }), false);
    assert.equal(evaluatesEveryTick({ track: trackedAgent('claude', 0), published: noAgent, now: 10 }), true);
    assert.equal(evaluatesEveryTick({ track: trackedAgent('claude', 0), published: { agent: 'claude', state: 'unknown', rule: 'startup_grace' }, now: afterGrace }), true);
    assert.equal(evaluatesEveryTick({ track: trackedAgent('claude', 0), published: working, now: afterGrace }), false);
  });

  it('asks for evaluation until the exit window after the alternate screen has passed', () => {
    const track = trackedAgent('agy', 0);
    const dialog: AgentReading = { agent: 'agy', state: 'blocked', rule: 'trust_prompt' };
    readAgent({ track, published: noAgent, now: afterGrace }, onAlternateScreen(seen('blocked', 'trust_prompt')));
    readAgent({ track, published: dialog, now: afterGrace + 100 }, seen('idle'));
    assert.equal(evaluatesEveryTick({ track, published: dialog, now: afterGrace + 200 }), true);
    assert.equal(evaluatesEveryTick({ track, published: dialog, now: afterGrace + 100 + alternateScreenExitHoldMs }), false);
  });
});
