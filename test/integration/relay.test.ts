import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { spawn } from 'node-pty';

const relayEntry = join(__dirname, '..', '..', 'src', 'host', 'relay.js');
const echoDelayMs = 300;

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('relay', () => {
  it('passes a character split across two input chunks unchanged', async () => {
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'VSHELL_SOCKET'));
    const relay = spawn(process.execPath, [relayEntry], { cols: 80, rows: 24, env: { ...env, SHELL: '/bin/cat' } });
    let output = '';
    relay.onData((data) => {
      output += data;
    });
    await pause(echoDelayMs);
    const bytes = Buffer.from('é\n', 'utf8');
    relay.write(bytes.subarray(0, 1));
    await pause(echoDelayMs);
    relay.write(bytes.subarray(1));
    await pause(echoDelayMs);
    relay.kill();
    assert.ok(output.includes('é'), `echoed "é", got ${JSON.stringify(output)}`);
    assert.ok(!output.includes('�'), `no replacement character in ${JSON.stringify(output)}`);
  });
});
