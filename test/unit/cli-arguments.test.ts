import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { parseCommand, standardInputText, typedText } from '../../src/cli/arguments';
import { keyNames } from '../../src/domain/keys';

describe('parseCommand', () => {
  it('reads "pane list"', () => {
    assert.deepEqual(parseCommand(['pane', 'list']), { method: 'pane.list' });
  });

  it('reads "--help" as a command', () => {
    assert.deepEqual(parseCommand(['--help']), { help: true });
    assert.deepEqual(parseCommand([]), { help: true });
  });

  it('reads "--skill" as a command', () => {
    assert.deepEqual(parseCommand(['--skill']), { skill: true });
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

  it('reads "pane focus" with the pane to focus', () => {
    assert.deepEqual(parseCommand(['pane', 'focus', '--pane', '4']), { method: 'pane.focus', pane: 4 });
  });

  it('rejects "pane focus" without a pane', () => {
    assert.deepEqual(parseCommand(['pane', 'focus']), { error: { code: 'usage', message: '"pane focus" needs --pane <id>' } });
  });

  it('rejects an option without its value', () => {
    assert.deepEqual(parseCommand(['pane', 'new', '--pane']), { error: { code: 'usage', message: `"pane new": Option '--pane <value>' argument missing; run "vshell --help"` } });
  });

  it('reads "pane read" as the last 80 lines of the caller by default', () => {
    assert.deepEqual(parseCommand(['pane', 'read']), { method: 'pane.read', pane: undefined, source: 'recent', lines: 80 });
    assert.deepEqual(parseCommand(['pane', 'read', '--pane', '2', '--lines', '5', '--source', 'recent']), { method: 'pane.read', pane: 2, source: 'recent', lines: 5 });
  });

  it('reads "pane read" of the visible rows', () => {
    assert.deepEqual(parseCommand(['pane', 'read', '--source', 'visible']), { method: 'pane.read', pane: undefined, source: 'visible' });
  });

  it('rejects "pane read" options it cannot use', () => {
    assert.deepEqual(parseCommand(['pane', 'read', '--source', 'visible', '--lines', '3']), { error: { code: 'usage', message: '--lines applies to --source recent only' } });
    assert.deepEqual(parseCommand(['pane', 'read', '--source', 'all']), { error: { code: 'usage', message: '--source takes recent or visible' } });
    assert.deepEqual(parseCommand(['pane', 'read', '--lines', '0']), { error: { code: 'usage', message: '--lines takes a number of lines such as 20' } });
  });

  it('reads "pane send-text" with its text, or "-" for standard input', () => {
    assert.deepEqual(parseCommand(['pane', 'send-text', '--pane', '2', '--text', 'ls -la']), { method: 'pane.send-text', pane: 2, text: 'ls -la' });
    assert.deepEqual(parseCommand(['pane', 'send-text', '--text', '-']), { method: 'pane.send-text', pane: undefined, text: standardInputText });
    assert.deepEqual(parseCommand(['pane', 'send-text', '--text=-x']), { method: 'pane.send-text', pane: undefined, text: '-x' });
  });

  it('rejects "pane send-text" without text', () => {
    const expected = { error: { code: 'usage', message: '"pane send-text" needs --text <text>' } };
    assert.deepEqual(parseCommand(['pane', 'send-text']), expected);
    assert.deepEqual(parseCommand(['pane', 'send-text', '--text', '']), expected);
  });

  it('reads "pane send-keys" as a list of key names', () => {
    assert.deepEqual(parseCommand(['pane', 'send-keys', '--pane', '3', '--keys', ' up  ctrl+c enter ']), { method: 'pane.send-keys', pane: 3, keys: ['up', 'ctrl+c', 'enter'] });
  });

  it('rejects "pane send-keys" without keys or with an unknown key', () => {
    const missing = { error: { code: 'usage', message: '"pane send-keys" needs --keys "<key> ..."' } };
    assert.deepEqual(parseCommand(['pane', 'send-keys']), missing);
    assert.deepEqual(parseCommand(['pane', 'send-keys', '--keys', '  ']), missing);
    assert.deepEqual(parseCommand(['pane', 'send-keys', '--keys', 'up f13']), { error: { code: 'usage', message: `unknown key "f13"; known keys: ${keyNames.join(', ')}` } });
  });

  it('reads "pane state" of the caller or of a pane', () => {
    assert.deepEqual(parseCommand(['pane', 'state']), { method: 'pane.state', pane: undefined });
    assert.deepEqual(parseCommand(['pane', 'state', '--pane', '3']), { method: 'pane.state', pane: 3 });
  });

  it('reads "pane wait" until idle or blocked by default, without a timeout', () => {
    assert.deepEqual(parseCommand(['pane', 'wait']), { method: 'pane.wait', pane: undefined, until: ['idle', 'blocked'], timeoutMs: undefined });
    assert.deepEqual(parseCommand(['pane', 'wait', '--pane', '2', '--until', 'working, blocked', '--timeout', '1500']), { method: 'pane.wait', pane: 2, until: ['working', 'blocked'], timeoutMs: 1500 });
  });

  it('rejects "pane wait" states and timeouts it cannot use', () => {
    const untilError = { error: { code: 'usage', message: '--until takes a comma list of idle, working, blocked' } };
    assert.deepEqual(parseCommand(['pane', 'wait', '--until', 'unknown']), untilError);
    assert.deepEqual(parseCommand(['pane', 'wait', '--until', 'idle,']), untilError);
    const timeoutError = { error: { code: 'usage', message: '--timeout takes milliseconds between 1 and 2147483647' } };
    assert.deepEqual(parseCommand(['pane', 'wait', '--timeout', '0']), timeoutError);
    assert.deepEqual(parseCommand(['pane', 'wait', '--timeout', '2147483648']), timeoutError);
    assert.deepEqual(parseCommand(['pane', 'wait', '--timeout', '1.5']), timeoutError);
  });

  it('reads "pane prompt" with its text, and its wait for the answer', () => {
    assert.deepEqual(parseCommand(['pane', 'prompt', '--text', 'hi']), { method: 'pane.prompt', pane: undefined, text: 'hi', wait: undefined });
    assert.deepEqual(parseCommand(['pane', 'prompt', '--pane', '2', '--text', standardInputText, '--wait']), { method: 'pane.prompt', pane: 2, text: '-', wait: { until: ['idle', 'blocked'], timeoutMs: undefined } });
    assert.deepEqual(parseCommand(['pane', 'prompt', '--text', 'hi', '--wait', '--until', 'blocked', '--timeout', '9000']), { method: 'pane.prompt', pane: undefined, text: 'hi', wait: { until: ['blocked'], timeoutMs: 9000 } });
  });

  it('rejects "pane prompt" without text, or with wait options but no --wait', () => {
    assert.deepEqual(parseCommand(['pane', 'prompt']), { error: { code: 'usage', message: '"pane prompt" needs --text <text>' } });
    assert.deepEqual(parseCommand(['pane', 'prompt', '--text', 'hi', '--timeout', '10']), { error: { code: 'usage', message: '--until and --timeout need --wait' } });
    assert.deepEqual(parseCommand(['pane', 'prompt', '--text', 'hi', '--wait=yes']), { error: { code: 'usage', message: '"pane prompt": Option \'--wait\' does not take an argument; run "vshell --help"' } });
  });

  it('rejects line counts that are not whole numbers', () => {
    assert.deepEqual(parseCommand(['pane', 'read', '--lines', '1e2']), { error: { code: 'usage', message: '--lines takes a number of lines such as 20' } });
    const negative = parseCommand(['pane', 'read', '--lines', '-3']);
    assert.ok('error' in negative, JSON.stringify(negative));
  });

  it('rejects key names that only look like keys', () => {
    for (const name of ['__proto__', 'constructor', 'ctrl+ab', 'ctrl+1', 'alt+']) {
      assert.deepEqual(parseCommand(['pane', 'send-keys', '--keys', name]), { error: { code: 'usage', message: `unknown key "${name}"; known keys: ${keyNames.join(', ')}` } }, name);
    }
  });
});

describe('typedText', () => {
  it('drops the one newline that ends piped text, in either line ending', () => {
    assert.equal(typedText('git status\n'), 'git status');
    assert.equal(typedText('git status\r\n'), 'git status');
    assert.equal(typedText('first\nsecond\n\n'), 'first\nsecond\n');
    assert.equal(typedText('no newline'), 'no newline');
  });
});
