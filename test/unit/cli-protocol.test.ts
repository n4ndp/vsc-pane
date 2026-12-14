import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { parseCommand } from '../../src/cli/arguments';
import { parseRequest } from '../../src/domain/protocol';

// The CLI sends what it parsed, with the caller's ancestry; the extension must read back the same request.
const commandLines = [
  ['pane', 'list'],
  ['pane', 'split', '--direction', 'up', '--pane', '2', '--command', 'npm test'],
  ['pane', 'new', '--pane', '2'],
  ['pane', 'read', '--pane', '2', '--lines', '5'],
  ['pane', 'read', '--source', 'visible'],
  ['pane', 'send-text', '--text', 'ls'],
  ['pane', 'send-keys', '--keys', 'up enter'],
  ['pane', 'state', '--pane', '2'],
  ['pane', 'wait', '--until', 'working', '--timeout', '900'],
  ['pane', 'wait'],
  ['pane', 'prompt', '--text', 'hi'],
  ['pane', 'prompt', '--text', 'hi', '--wait'],
  ['pane', 'prompt', '--pane', '3', '--text', 'hi', '--wait', '--until', 'blocked', '--timeout', '900'],
];

describe('CLI requests on the wire', () => {
  for (const argv of commandLines) {
    it(`reads back "${argv.join(' ')}"`, () => {
      const command = parseCommand(argv);
      assert.ok('method' in command, JSON.stringify(command));
      const sent = { ...command, ancestorPids: [7] };
      // Listing does not depend on the caller, so its request drops the ancestry.
      assert.deepEqual(parseRequest(JSON.stringify(sent)), command.method === 'pane.list' ? command : sent);
    });
  }
});
