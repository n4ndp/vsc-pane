import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { createScreen, type Screen } from '../../src/emulator/screen';

async function screenWith(output: string, size = { columns: 20, rows: 5 }): Promise<Screen> {
  const screen = createScreen({ ...size, snapshot: '' });
  screen.write(output);
  await screen.whenParsed(() => undefined);
  return screen;
}

describe('screen', () => {
  it('reads the last lines without the blank rows below the cursor', async () => {
    const screen = await screenWith('one\r\ntwo\r\nthree\r\n');
    assert.deepEqual(screen.recentLines(2), ['two', 'three']);
    assert.deepEqual(screen.recentLines(10), ['one', 'two', 'three']);
  });

  it('reads lines that scrolled off the screen', async () => {
    const screen = await screenWith(Array.from({ length: 12 }, (_, index) => `line ${String(index)}`).join('\r\n'));
    assert.deepEqual(screen.recentLines(12).slice(0, 2), ['line 0', 'line 1']);
    assert.deepEqual(screen.visibleLines(), ['line 7', 'line 8', 'line 9', 'line 10', 'line 11']);
  });

  it('joins the rows of a line the terminal wrapped, keeping the space at the wrap', async () => {
    const screen = await screenWith('abcd efgh ijklmnop qr\r\nnext', { columns: 10, rows: 5 });
    assert.deepEqual(screen.recentLines(5), ['abcd efgh ijklmnop qr', 'next']);
    assert.deepEqual(screen.visibleLines(), ['abcd efgh ijklmnop qr', 'next']);
  });

  it('keeps wide characters whole across the wrap', async () => {
    const screen = await screenWith('abcdefghi日本', { columns: 10, rows: 5 });
    assert.deepEqual(screen.recentLines(5), ['abcdefghi日本']);
  });

  it('keeps only the text the program wrote, not its colors or cursor moves', async () => {
    const screen = await screenWith('\u001b[31mred\u001b[0m and \u001b[1mbold\u001b[0m\r\nabc\u001b[2Dz');
    assert.deepEqual(screen.recentLines(5), ['red and bold', 'azc']);
  });

  it('follows the application cursor mode the program sets', async () => {
    const screen = await screenWith('\u001b[?1h');
    assert.equal(screen.applicationCursorKeys(), true);
    screen.write('\u001b[?1l');
    assert.equal(await screen.whenParsed(() => screen.applicationCursorKeys()), false);
  });

  it('rebuilds text and modes from a snapshot of another screen', async () => {
    const source = await screenWith('\u001b[?1hfirst\r\n\u001b[32msecond\u001b[0m\r\n');
    const copy = createScreen({ columns: 20, rows: 5, snapshot: source.snapshot(1000) });
    assert.deepEqual(await copy.whenParsed(() => copy.recentLines(5)), ['first', 'second']);
    assert.equal(copy.applicationCursorKeys(), true);
  });

  it('takes a snapshot of the screen alone when asked for no scrollback', async () => {
    const source = await screenWith(Array.from({ length: 8 }, (_, index) => `row ${String(index)}`).join('\r\n'));
    const copy = createScreen({ columns: 20, rows: 5, snapshot: source.snapshot(0) });
    assert.deepEqual(await copy.whenParsed(() => copy.recentLines(10)), ['row 3', 'row 4', 'row 5', 'row 6', 'row 7']);
  });

  it('rewraps its rows when the terminal is resized', async () => {
    const screen = await screenWith('0123456789abcdef', { columns: 10, rows: 5 });
    screen.resize({ columns: 20, rows: 5 });
    assert.deepEqual(await screen.whenParsed(() => screen.visibleLines()), ['0123456789abcdef']);
    assert.equal(screen.size().columns, 20);
  });

  it('reads the screen as it was when the read was asked for, without output written after', async () => {
    const screen = createScreen({ columns: 20, rows: 5, snapshot: '' });
    screen.write('A\r\n');
    const snapshot = screen.whenParsed(() => screen.snapshot(0));
    screen.write('B\r\n');
    const copy = createScreen({ columns: 20, rows: 5, snapshot: await snapshot });
    assert.deepEqual(await copy.whenParsed(() => copy.recentLines(5)), ['A']);
  });

  it('answers a pending read when the screen is disposed', { timeout: 2000 }, async () => {
    const screen = createScreen({ columns: 20, rows: 5, snapshot: 'before\r\n' });
    const pending = screen.whenParsed(() => screen.recentLines(5));
    screen.dispose();
    assert.ok(Array.isArray(await pending));
  });

  it('reads only the alternate screen while a full-screen program shows it', async () => {
    const screen = await screenWith('main\r\n\u001b[?1049hALT');
    assert.deepEqual(screen.recentLines(5), ['', 'ALT']);
    screen.write('\u001b[?1049l');
    assert.deepEqual(await screen.whenParsed(() => screen.recentLines(5)), ['main']);
  });

  it('counts a wrapped line once when reading recent lines', async () => {
    const screen = await screenWith('first\r\n0123456789abcdefghij', { columns: 10, rows: 5 });
    assert.deepEqual(screen.recentLines(1), ['0123456789abcdefghij']);
  });
});
