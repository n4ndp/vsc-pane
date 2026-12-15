import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { keyNames } from '../../src/domain/keys';
import { encodeError, encodeResult, parseRequest } from '../../src/domain/protocol';

describe('parseRequest', () => {
  it('accepts a host attach with its process id and its inner shell', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42,"shellPid":43}'), { method: 'host.attach', hostPid: 42, shellPid: 43, screen: undefined });
  });

  it('accepts a host attach with the size and snapshot of its screen', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42,"shellPid":43,"columns":80,"rows":24,"snapshot":"$ ls"}'), {
      method: 'host.attach',
      hostPid: 42,
      shellPid: 43,
      screen: { columns: 80, rows: 24, snapshot: '$ ls' },
    });
  });

  it('rejects a host snapshot without the size of its screen', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42,"rows":24,"snapshot":""}'), { error: { code: 'bad_request', message: 'columns must be a positive integer' } });
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42,"columns":80,"rows":24,"snapshot":7}'), { error: { code: 'bad_request', message: 'snapshot must be a string' } });
  });

  it('accepts host output and resize notifications', () => {
    assert.deepEqual(parseRequest('{"method":"host.output","data":"\\u001b[31mred"}'), { method: 'host.output', data: '\u001b[31mred' });
    assert.deepEqual(parseRequest('{"method":"host.resize","columns":100,"rows":30}'), { method: 'host.resize', columns: 100, rows: 30 });
  });

  it('rejects host output without its data and a resize without its size', () => {
    assert.deepEqual(parseRequest('{"method":"host.output"}'), { error: { code: 'bad_request', message: 'data must be a string' } });
    assert.deepEqual(parseRequest('{"method":"host.resize","columns":100}'), { error: { code: 'bad_request', message: 'rows must be a positive integer' } });
  });

  it('accepts a host attach from a relay that does not report its shell', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42}'), { method: 'host.attach', hostPid: 42, shellPid: undefined, screen: undefined });
  });

  it('rejects a host attach whose shell is not a positive integer', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42,"shellPid":0}'), { error: { code: 'bad_request', message: 'shellPid must be a positive integer' } });
  });

  it('accepts a split with its direction, anchor and command', () => {
    assert.deepEqual(parseRequest('{"method":"pane.split","ancestorPids":[7,1],"direction":"up","pane":3,"command":"npm test"}'), {
      method: 'pane.split',
      ancestorPids: [7, 1],
      direction: 'up',
      pane: 3,
      command: 'npm test',
    });
  });

  it('accepts a split next to the caller without a command', () => {
    assert.deepEqual(parseRequest('{"method":"pane.split","ancestorPids":[7],"direction":"left"}'), {
      method: 'pane.split',
      ancestorPids: [7],
      direction: 'left',
      pane: undefined,
      command: undefined,
    });
  });

  it('rejects a split without a known direction', () => {
    const expected = { error: { code: 'bad_request', message: 'direction must be one of left, right, up, down' } };
    assert.deepEqual(parseRequest('{"method":"pane.split","ancestorPids":[7],"direction":"diagonal"}'), expected);
    assert.deepEqual(parseRequest('{"method":"pane.split","ancestorPids":[7]}'), expected);
  });

  it('accepts a new tab with its anchor and command', () => {
    assert.deepEqual(parseRequest('{"method":"pane.new","ancestorPids":[7],"pane":2,"command":"ls"}'), { method: 'pane.new', ancestorPids: [7], pane: 2, command: 'ls' });
  });

  it('rejects pane requests without the caller ancestry', () => {
    const expected = { error: { code: 'bad_request', message: 'ancestorPids must be a list of positive integers' } };
    assert.deepEqual(parseRequest('{"method":"pane.new"}'), expected);
    assert.deepEqual(parseRequest('{"method":"pane.new","ancestorPids":[7,"8"]}'), expected);
  });

  it('rejects an anchor that is not a pane id', () => {
    assert.deepEqual(parseRequest('{"method":"pane.new","ancestorPids":[7],"pane":"2"}'), { error: { code: 'bad_request', message: 'pane must be a positive integer' } });
  });

  it('rejects a command that is not text', () => {
    assert.deepEqual(parseRequest('{"method":"pane.new","ancestorPids":[7],"command":5}'), { error: { code: 'bad_request', message: 'command must be a string' } });
  });

  it('accepts a read of the recent lines or of the visible rows of a pane', () => {
    assert.deepEqual(parseRequest('{"method":"pane.read","ancestorPids":[7],"pane":2,"source":"recent","lines":20}'), { method: 'pane.read', ancestorPids: [7], pane: 2, source: 'recent', lines: 20 });
    assert.deepEqual(parseRequest('{"method":"pane.read","ancestorPids":[7],"source":"visible"}'), { method: 'pane.read', ancestorPids: [7], pane: undefined, source: 'visible' });
  });

  it('rejects a read without a known source or with lines the source does not take', () => {
    assert.deepEqual(parseRequest('{"method":"pane.read","ancestorPids":[7],"source":"all"}'), { error: { code: 'bad_request', message: 'source must be one of recent, visible' } });
    assert.deepEqual(parseRequest('{"method":"pane.read","ancestorPids":[7],"source":"recent"}'), { error: { code: 'bad_request', message: 'lines must be a positive integer' } });
    assert.deepEqual(parseRequest('{"method":"pane.read","ancestorPids":[7],"source":"visible","lines":3}'), { error: { code: 'bad_request', message: 'lines applies to source recent only' } });
  });

  it('accepts text and keys to send to a pane', () => {
    assert.deepEqual(parseRequest('{"method":"pane.send-text","ancestorPids":[7],"pane":2,"text":"ls -la"}'), { method: 'pane.send-text', ancestorPids: [7], pane: 2, text: 'ls -la' });
    assert.deepEqual(parseRequest('{"method":"pane.send-keys","ancestorPids":[7],"keys":["up","enter"]}'), { method: 'pane.send-keys', ancestorPids: [7], pane: undefined, keys: ['up', 'enter'] });
  });

  it('rejects empty text and keys that are not named keys', () => {
    assert.deepEqual(parseRequest('{"method":"pane.send-text","ancestorPids":[7],"text":""}'), { error: { code: 'bad_request', message: 'text must be a non-empty string' } });
    assert.deepEqual(parseRequest('{"method":"pane.send-keys","ancestorPids":[7],"keys":[]}'), { error: { code: 'bad_request', message: 'keys must be a non-empty list of key names' } });
    assert.deepEqual(parseRequest('{"method":"pane.send-keys","ancestorPids":[7],"keys":"enter"}'), { error: { code: 'bad_request', message: 'keys must be a non-empty list of key names' } });
    assert.deepEqual(parseRequest('{"method":"pane.send-keys","ancestorPids":[7],"keys":["up","f13"]}'), { error: { code: 'bad_request', message: `unknown key "f13"; known keys: ${keyNames.join(', ')}` } });
  });

  it('accepts a focus request for a pane', () => {
    assert.deepEqual(parseRequest('{"method":"pane.focus","ancestorPids":[7],"pane":2}'), { method: 'pane.focus', ancestorPids: [7], pane: 2 });
  });

  it('rejects a focus request without the pane to focus', () => {
    assert.deepEqual(parseRequest('{"method":"pane.focus","ancestorPids":[7]}'), { error: { code: 'bad_request', message: 'pane must be a positive integer' } });
  });

  it('accepts state and wait requests for a pane', () => {
    assert.deepEqual(parseRequest('{"method":"pane.state","ancestorPids":[7],"pane":2}'), { method: 'pane.state', ancestorPids: [7], pane: 2 });
    assert.deepEqual(parseRequest('{"method":"pane.wait","ancestorPids":[7],"until":["idle","blocked"],"timeoutMs":500}'), {
      method: 'pane.wait',
      ancestorPids: [7],
      pane: undefined,
      until: ['idle', 'blocked'],
      timeoutMs: 500,
    });
  });

  it('rejects a wait without known states or with a timeout setTimeout cannot keep', () => {
    const untilError = { error: { code: 'bad_request', message: 'until must be a non-empty list of idle, working, blocked' } };
    assert.deepEqual(parseRequest('{"method":"pane.wait","ancestorPids":[7],"until":[]}'), untilError);
    assert.deepEqual(parseRequest('{"method":"pane.wait","ancestorPids":[7],"until":["unknown"]}'), untilError);
    assert.deepEqual(parseRequest('{"method":"pane.wait","ancestorPids":[7],"until":["idle"],"timeoutMs":2147483648}'), { error: { code: 'bad_request', message: 'timeoutMs must be at most 2147483647' } });
    assert.deepEqual(parseRequest('{"method":"pane.wait","ancestorPids":[7],"until":["idle"],"timeoutMs":0}'), { error: { code: 'bad_request', message: 'timeoutMs must be a positive integer' } });
  });

  it('accepts a prompt with or without a wait for its answer', () => {
    assert.deepEqual(parseRequest('{"method":"pane.prompt","ancestorPids":[7],"text":"hi"}'), { method: 'pane.prompt', ancestorPids: [7], pane: undefined, text: 'hi', wait: undefined });
    assert.deepEqual(parseRequest('{"method":"pane.prompt","ancestorPids":[7],"pane":3,"text":"hi","wait":{"until":["idle"],"timeoutMs":9000}}'), {
      method: 'pane.prompt',
      ancestorPids: [7],
      pane: 3,
      text: 'hi',
      wait: { until: ['idle'], timeoutMs: 9000 },
    });
  });

  it('rejects a prompt without text, or with a wait that is not a wait condition', () => {
    assert.deepEqual(parseRequest('{"method":"pane.prompt","ancestorPids":[7],"text":""}'), { error: { code: 'bad_request', message: 'text must be a non-empty string' } });
    assert.deepEqual(parseRequest('{"method":"pane.prompt","ancestorPids":[7],"text":"hi","wait":true}'), { error: { code: 'bad_request', message: 'wait must be an object with until and timeoutMs' } });
    assert.deepEqual(parseRequest('{"method":"pane.prompt","ancestorPids":[7],"text":"hi","wait":{"until":["unknown"]}}'), { error: { code: 'bad_request', message: 'until must be a non-empty list of idle, working, blocked' } });
  });

  it('accepts a pane list request', () => {
    assert.deepEqual(parseRequest('{"method":"pane.list"}'), { method: 'pane.list' });
  });

  it('rejects text that is not JSON', () => {
    assert.deepEqual(parseRequest('nope'), { error: { code: 'bad_request', message: 'request is not valid JSON' } });
  });

  it('rejects JSON that is not an object', () => {
    assert.deepEqual(parseRequest('[1]'), { error: { code: 'bad_request', message: 'request must be a JSON object' } });
    assert.deepEqual(parseRequest('null'), { error: { code: 'bad_request', message: 'request must be a JSON object' } });
  });

  it('rejects an unknown method', () => {
    assert.deepEqual(parseRequest('{"method":"pane.explode"}'), { error: { code: 'unknown_method', message: 'unknown method "pane.explode"' } });
  });

  it('rejects a host attach without a positive integer process id', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":"42"}'), { error: { code: 'bad_request', message: 'hostPid must be a positive integer' } });
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":99999999999999999999}'), { error: { code: 'bad_request', message: 'hostPid must be a positive integer' } });
  });
});

describe('encoding', () => {
  it('writes one JSON line per message', () => {
    assert.equal(encodeResult({ paneId: 3 }), '{"result":{"paneId":3}}\n');
    assert.equal(encodeError({ code: 'bad_request', message: 'x' }), '{"error":{"code":"bad_request","message":"x"}}\n');
  });
});
