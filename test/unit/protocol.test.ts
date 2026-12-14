import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { encodeError, encodeResult, parseRequest } from '../../src/domain/protocol';

describe('parseRequest', () => {
  it('accepts a host attach with its process id', () => {
    assert.deepEqual(parseRequest('{"method":"host.attach","hostPid":42}'), { method: 'host.attach', hostPid: 42 });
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
