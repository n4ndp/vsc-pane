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
  });
});
