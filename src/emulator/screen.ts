import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal, type IBuffer, type IBufferCell, type IBufferLine } from '@xterm/headless';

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
  snapshot(scrollback: number): string;
  dispose(): void;
}

export const scrollbackRows = 1000;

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
  return {
    write: (data) => {
      terminal.write(data);
    },
    resize: (size) => {
      terminal.resize(size.columns, size.rows);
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
    snapshot: (scrollback) => serializer.serialize({ scrollback }),
    dispose: () => {
      terminal.dispose();
    },
  };
}
