import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal, type IBuffer, type IBufferCell, type IBufferLine } from '@xterm/headless';
import type { DetectionInput } from '../domain/detection';

export interface ScreenSize {
  readonly columns: number;
  readonly rows: number;
}

export interface ScreenState extends ScreenSize {
  readonly snapshot: string;
}

export interface Screen {
  write(data: string): void;
  resize(size: ScreenSize): void;
  whenParsed<Value>(read: () => Value): Promise<Value>;
  size(): ScreenSize;
  recentLines(count: number): string[];
  visibleLines(): string[];
  applicationCursorKeys(): boolean;
  bracketedPasteMode(): boolean;
  alternateScreen(): boolean;
  detectionInput(): DetectionInput;
  clearAgentEvidence(): void;
  contentVersion(): number;
  snapshot(scrollback: number): string;
  dispose(): void;
}

export const scrollbackRows = 1000;
const progressOscCode = 9;

// A cell nothing was written to is empty and one column wide; the second half of a wide character is zero wide.
const isUnwritten = (cell: IBufferCell | undefined): boolean => cell?.getChars() === '' && cell.getWidth() === 1;

// Widening a terminal does not reflow the line holding the cursor, so a wrapped row can end in cells nobody wrote.
function writtenText(row: IBufferLine, cell: IBufferCell): string {
  let end = row.length;
  while (end > 0 && isUnwritten(row.getCell(end - 1, cell))) end -= 1;
  return row.translateToString(false, 0, end);
}

// A row the terminal wrapped continues the line above it; the program wrote both rows as one line.
function logicalLines(buffer: IBuffer, start: number, end: number): string[] {
  const lines: string[] = [];
  const cell = buffer.getNullCell();
  for (let index = start; index < end; index += 1) {
    const row = buffer.getLine(index);
    const text = row === undefined ? '' : writtenText(row, cell);
    const head = row?.isWrapped === true ? lines.pop() : undefined;
    lines.push((head ?? '') + text);
  }
  return lines.map((line) => line.trimEnd());
}

const rowText = (buffer: IBuffer, index: number): string => buffer.getLine(index)?.translateToString(true).trimEnd() ?? '';

// The primary screen is read up to its last written row or the cursor row, whichever is lower.
function detectionEnd(buffer: IBuffer): number {
  const last = buffer.length - 1;
  if (buffer.type === 'alternate') return last;
  for (let index = last; index >= buffer.baseY; index -= 1) {
    if (rowText(buffer, index).trim() !== '') return Math.max(index, Math.min(buffer.baseY + buffer.cursorY, last));
  }
  return last;
}

// Herdr's detection text: as many rows as the screen has, ending at detectionEnd, so a short program output is
// read together with the rows above it; trailing blank rows are dropped and the text ends with a line break.
function detectionText(terminal: Terminal): string {
  const buffer = terminal.buffer.active;
  const end = detectionEnd(buffer);
  const start = Math.max(0, end + 1 - terminal.rows);
  const rows = Array.from({ length: end + 1 - start }, (_, offset) => rowText(buffer, start + offset));
  const text = rows.slice(0, rows.findLastIndex((row) => row.trim() !== '') + 1).join('\n');
  return text === '' ? text : `${text}\n`;
}

const maxOscEvidenceLength = 256;

// Titles and progress reports are untrusted program output: xterm's parser already drops control characters inside
// them, and like Herdr their length is capped.
const oscEvidence = (payload: string): string => Array.from(payload).slice(0, maxOscEvidenceLength).join('');

function withoutTrailingBlankLines(lines: readonly string[]): string[] {
  const last = lines.findLastIndex((line) => line !== '');
  return lines.slice(0, last + 1);
}

export function createScreen({ columns, rows, snapshot }: ScreenState): Screen {
  const terminal = new Terminal({ cols: columns, rows, scrollback: scrollbackRows, allowProposedApi: true });
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);
  terminal.write(snapshot);
  const buffer = (): IBuffer => terminal.buffer.active;
  const evidence = { title: '', progress: '', version: 0 };
  const changed = (): void => {
    evidence.version += 1;
  };
  terminal.onTitleChange((title) => {
    evidence.title = oscEvidence(title);
  });
  terminal.parser.registerOscHandler(progressOscCode, (payload) => {
    evidence.progress = oscEvidence(payload);
    return false;
  });
  return {
    write: (data) => {
      terminal.write(data, changed);
    },
    resize: (size) => {
      terminal.resize(size.columns, size.rows);
      changed();
    },
    // Parsing is asynchronous: the callback of an empty write runs once everything written before it is on the
    // screen and before anything written after it, so the read sees exactly that point.
    whenParsed: (read) =>
      new Promise((resolve) => {
        terminal.write('', () => {
          resolve(read());
        });
      }),
    size: () => ({ columns: terminal.cols, rows: terminal.rows }),
    recentLines: (count) => withoutTrailingBlankLines(logicalLines(buffer(), 0, buffer().length)).slice(-count),
    visibleLines: () => withoutTrailingBlankLines(logicalLines(buffer(), buffer().viewportY, buffer().viewportY + terminal.rows)),
    applicationCursorKeys: () => terminal.modes.applicationCursorKeysMode,
    bracketedPasteMode: () => terminal.modes.bracketedPasteMode,
    alternateScreen: () => buffer().type === 'alternate',
    detectionInput: () => ({ screen: detectionText(terminal), title: evidence.title, progress: evidence.progress }),
    clearAgentEvidence: () => {
      evidence.title = '';
      evidence.progress = '';
    },
    contentVersion: () => evidence.version,
    snapshot: (scrollback) => serializer.serialize({ scrollback }),
    dispose: () => {
      terminal.dispose();
    },
  };
}
