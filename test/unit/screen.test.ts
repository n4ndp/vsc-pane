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

describe('screen detection input', () => {
  const detectionText = async (output: string, size = { columns: 20, rows: 5 }): Promise<string> => (await screenWith(output, size)).detectionInput().screen;

  it('reads as many rows as the screen has, ending at the last written row, with a final line break', async () => {
    assert.equal(await detectionText('one\r\ntwo'), 'one\ntwo\n');
    assert.equal(await detectionText(''), '');
  });

  it('takes rows from the scrollback when the bottom of the screen is blank', async () => {
    const lines = Array.from({ length: 8 }, (_, index) => `l${String(index)}`).join('\r\n');
    assert.equal(await detectionText(`${lines}\u001b[2J\u001b[Htop`), 'l0\nl1\nl2\ntop\n');
  });

  it('ends at the cursor row when it is below the written rows, without trailing blank rows', async () => {
    assert.equal(await detectionText('a\r\n\r\n\r\n'), 'a\n');
    assert.equal(await detectionText('a\r\n\r\nb   \r\n'), 'a\n\nb\n');
  });

  it('reads physical rows, so a wrapped line spans two rows', async () => {
    assert.equal(await detectionText('0123456789abc', { columns: 10, rows: 5 }), '0123456789\nabc\n');
  });

  it('reads the last rows of the alternate screen', async () => {
    assert.equal(await detectionText('main\r\n\u001b[?1049h\u001b[3;1Hmenu'), '\n\nmenu\n');
  });

  it('keeps the latest OSC 0 or 2 title and OSC 9 report, without control characters and capped', async () => {
    const screen = await screenWith('\u001b]0;⠂ Working\u0007\u001b]9;4;3;\u0007');
    assert.deepEqual(screen.detectionInput(), { screen: '', title: '⠂ Working', progress: '4;3;' });
    screen.write(`\u001b]2;a\u0001b${'x'.repeat(300)}\u001b\\`);
    const title = await screen.whenParsed(() => screen.detectionInput().title);
    assert.equal(title, `ab${'x'.repeat(254)}`);
  });

  it('forgets the title and progress when an agent is replaced', async () => {
    const screen = await screenWith('\u001b]0;✳ Claude\u0007\u001b]9;4;0;\u0007');
    screen.clearAgentEvidence();
    assert.deepEqual(screen.detectionInput(), { screen: '', title: '', progress: '' });
  });

  it('counts parsed output and resizes as content changes', async () => {
    const screen = await screenWith('');
    const before = screen.contentVersion();
    screen.write('x');
    await screen.whenParsed(() => undefined);
    screen.resize({ columns: 30, rows: 5 });
    assert.equal(screen.contentVersion(), before + 2);
  });

  it('reports the bracketed paste mode the program turned on', async () => {
    assert.equal((await screenWith('')).bracketedPasteMode(), false);
    assert.equal((await screenWith('\u001b[?2004h')).bracketedPasteMode(), true);
  });
});
