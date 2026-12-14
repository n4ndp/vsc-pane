export interface InputModes {
  readonly applicationCursorKeys: boolean;
}

const fixedKeys: Readonly<Record<string, string>> = {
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

// Cursor and home/end keys change their prefix when the program turns on application cursor mode (DECCKM).
const cursorKeyFinals: Readonly<Record<string, string>> = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };

export const keyNames = [...Object.keys(fixedKeys), ...Object.keys(cursorKeyFinals), 'ctrl+<letter>', 'alt+<key>'];

const lookup = (table: Readonly<Record<string, string>>, key: string): string | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
const controlLetter = (letter: string): string => String.fromCharCode(letter.charCodeAt(0) - 'a'.charCodeAt(0) + 1);

// Alt sends Escape before the key; a single character keeps its case, so alt+X is a different key from alt+x.
function encodeAlt(name: string, modes: InputModes): string | undefined {
  const key = /^alt\+(.+)$/i.exec(name)?.[1];
  if (key === undefined) return undefined;
  const encoded = key.length === 1 ? key : encodeKey(key, modes);
  return encoded === undefined ? undefined : `\u001b${encoded}`;
}

function encodeKey(name: string, modes: InputModes): string | undefined {
  const key = name.toLowerCase();
  const fixed = lookup(fixedKeys, key);
  if (fixed !== undefined) return fixed;
  const final = lookup(cursorKeyFinals, key);
  if (final !== undefined) return `${modes.applicationCursorKeys ? '\u001bO' : '\u001b['}${final}`;
  const letter = /^ctrl\+([a-z])$/.exec(key)?.[1];
  return letter === undefined ? encodeAlt(name, modes) : controlLetter(letter);
}

export const unknownKeyMessage = (name: string): string => `unknown key "${name}"; known keys: ${keyNames.join(', ')}`;

export const isKnownKey = (name: string): boolean => encodeKey(name, { applicationCursorKeys: false }) !== undefined;

export function encodeKeys(names: readonly string[], modes: InputModes): string {
  return names
    .map((name) => {
      const encoded = encodeKey(name, modes);
      if (encoded === undefined) throw new Error(`unknown key "${name}"`);
      return encoded;
    })
    .join('');
}
