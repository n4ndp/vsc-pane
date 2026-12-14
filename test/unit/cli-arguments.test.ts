import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { parseCommand } from '../../src/cli/arguments';

describe('parseCommand', () => {
  it('reads "pane list"', () => {
    assert.deepEqual(parseCommand(['pane', 'list']), { method: 'pane.list' });
  });

  it('reads "--help" as a command', () => {
    assert.deepEqual(parseCommand(['--help']), { help: true });
    assert.deepEqual(parseCommand([]), { help: true });
  });

  it('rejects an unknown command', () => {
    assert.deepEqual(parseCommand(['pane', 'explode']), { error: { code: 'usage', message: 'unknown command "pane explode"; run "vshell --help"' } });
  });

  it('rejects extra arguments', () => {
    assert.deepEqual(parseCommand(['pane', 'list', '--all']), { error: { code: 'usage', message: 'unexpected arguments after "pane list": --all' } });
    assert.deepEqual(parseCommand(['pane', 'list', 'extra']), { error: { code: 'usage', message: 'unexpected arguments after "pane list": extra' } });
  });

  it('rejects options a command does not take', () => {
    assert.deepEqual(parseCommand(['pane', 'new', '--direction', 'up']), { error: { code: 'usage', message: 'unexpected arguments after "pane new": --direction up' } });
    assert.deepEqual(parseCommand(['pane', 'split', '--direction', 'up', 'now']), { error: { code: 'usage', message: 'unexpected arguments after "pane split": now' } });
  });

  it('reads "pane split" with its direction, anchor and command', () => {
    assert.deepEqual(parseCommand(['pane', 'split', '--direction', 'down', '--pane', '3', '--command', 'npm test']), {
      method: 'pane.split',
      direction: 'down',
      pane: 3,
      command: 'npm test',
    });
  });

  it('reads "pane split" next to the caller', () => {
    assert.deepEqual(parseCommand(['pane', 'split', '--direction', 'right']), { method: 'pane.split', direction: 'right', pane: undefined, command: undefined });
  });

  it('rejects "pane split" without a known direction', () => {
    const expected = { error: { code: 'usage', message: '"pane split" needs --direction left|right|up|down' } };
    assert.deepEqual(parseCommand(['pane', 'split']), expected);
    assert.deepEqual(parseCommand(['pane', 'split', '--direction', 'diagonal']), expected);
  });

  it('reads "pane new" with an anchor and a command', () => {
    assert.deepEqual(parseCommand(['pane', 'new', '--pane', '2', '--command', 'ls']), { method: 'pane.new', pane: 2, command: 'ls' });
    assert.deepEqual(parseCommand(['pane', 'new']), { method: 'pane.new', pane: undefined, command: undefined });
  });

  it('rejects a pane that is not a pane id', () => {
    const expected = { error: { code: 'usage', message: '--pane takes a pane id such as 2' } };
    assert.deepEqual(parseCommand(['pane', 'new', '--pane', 'p2']), expected);
    assert.deepEqual(parseCommand(['pane', 'split', '--direction', 'up', '--pane', '0']), expected);
  });

  it('rejects an option without its value', () => {
    assert.deepEqual(parseCommand(['pane', 'new', '--pane']), { error: { code: 'usage', message: `"pane new": Option '--pane <value>' argument missing; run "vshell --help"` } });
  });
});
