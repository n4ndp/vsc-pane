export interface TitleFilterResult {
  readonly visible: string;
  readonly titles: readonly string[];
  readonly pending: string;
}

const maxPendingLength = 4096;
// eslint-disable-next-line no-control-regex -- terminal escape sequences are control characters by definition
const titleSequence = /\u001b\][012];([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex -- terminal escape sequences are control characters by definition
const unfinishedTitle = /\u001b(?:\](?:[012](?:;[^\u0007]*)?)?)?$/;

// The relay owns the tab title, so OSC 0/1/2 titles from the inner program are taken out of the byte stream.
export function filterTitles(pending: string, chunk: string): TitleFilterResult {
  const titles: string[] = [];
  const text = (pending + chunk).replace(titleSequence, (_sequence, title: string) => {
    titles.push(title);
    return '';
  });
  const tail = unfinishedTitle.exec(text)?.[0] ?? '';
  const held = tail.length <= maxPendingLength ? tail : '';
  return { visible: text.slice(0, text.length - held.length), titles, pending: held };
}
