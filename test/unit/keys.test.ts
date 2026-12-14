import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { encodeKeys, isKnownKey } from '../../src/domain/keys';

const normal = { applicationCursorKeys: false };
const application = { applicationCursorKeys: true };

describe('encodeKeys', () => {
  it('sends the bytes a terminal sends for each named key', () => {
    const expected: Readonly<Record<string, string>> = {
      enter: '\r',
      esc: '\u001b',
      escape: '\u001b',
      tab: '\t',
      'shift+tab': '\u001b[Z',
      space: ' ',
      backspace: '\u007f',
      delete: '\u001b[3~',
      pageup: '\u001b[5~',
      pagedown: '\u001b[6~',
    };
    for (const [name, bytes] of Object.entries(expected)) assert.equal(encodeKeys([name], normal), bytes, name);
  });

  it('sends cursor keys in the form the application cursor mode asks for', () => {
    assert.equal(encodeKeys(['up', 'down', 'right', 'left', 'home', 'end'], normal), '\u001b[A\u001b[B\u001b[C\u001b[D\u001b[H\u001b[F');
    assert.equal(encodeKeys(['up', 'down', 'right', 'left', 'home', 'end'], application), '\u001bOA\u001bOB\u001bOC\u001bOD\u001bOH\u001bOF');
  });

  it('sends control letters and alt combinations', () => {
    assert.equal(encodeKeys(['ctrl+c', 'ctrl+A'], normal), '\u0003\u0001');
    assert.equal(encodeKeys(['alt+x', 'alt+X', 'alt+enter'], normal), '\u001bx\u001bX\u001b\r');
    assert.equal(encodeKeys(['alt+up'], application), '\u001b\u001bOA');
  });

  it('reads key names in any case', () => {
    assert.equal(encodeKeys(['ENTER', 'Up', 'Shift+Tab'], normal), '\r\u001b[A\u001b[Z');
  });
});

describe('isKnownKey', () => {
  it('tells named keys from unknown words', () => {
    assert.deepEqual(['enter', 'ctrl+z', 'alt+.', 'alt+pageup'].map(isKnownKey), [true, true, true, true]);
    assert.deepEqual(['f13', 'ctrl+1', 'ctrl+', 'alt+', 'alt+nope', 'hello'].map(isKnownKey), [false, false, false, false, false, false]);
  });
});
