import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { filterTitles } from '../../src/domain/title-filter';

const esc = '\u001b';
const bel = '\u0007';

describe('filterTitles', () => {
  it('removes title sequences ended by BEL or ST and returns their text', () => {
    const result = filterTitles('', `a${esc}]0;one${bel}b${esc}]2;two${esc}\\c`);
    assert.deepEqual(result, { visible: 'abc', titles: ['one', 'two'], pending: '' });
  });

  it('passes other OSC sequences through unchanged', () => {
    const cwd = `${esc}]7;file://host/tmp${bel}`;
    const mark = `${esc}]133;A${bel}`;
    assert.deepEqual(filterTitles('', `${cwd}${mark}$ `), { visible: `${cwd}${mark}$ `, titles: [], pending: '' });
  });

  it('holds back a title split across chunks', () => {
    const first = filterTitles('', `x${esc}]0;Fix lo`);
    assert.deepEqual(first, { visible: 'x', titles: [], pending: `${esc}]0;Fix lo` });
    assert.deepEqual(filterTitles(first.pending, `gin bug${esc}\\y`), { visible: 'y', titles: ['Fix login bug'], pending: '' });
  });

  it('holds back a trailing escape that may start a title', () => {
    const first = filterTitles('', `x${esc}`);
    assert.deepEqual(first, { visible: 'x', titles: [], pending: esc });
    assert.deepEqual(filterTitles(first.pending, '[31mred'), { visible: `${esc}[31mred`, titles: [], pending: '' });
  });

  it('releases an unterminated title that grows past the limit', () => {
    const long = `${esc}]0;${'x'.repeat(5000)}`;
    assert.deepEqual(filterTitles('', long), { visible: long, titles: [], pending: '' });
  });
});
