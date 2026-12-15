import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseCommand } from '../../src/cli/arguments';

const repositoryRoot = join(__dirname, '..', '..', '..');
const skill = readFileSync(join(repositoryRoot, 'skills', 'vsc-shell', 'SKILL.md'), 'utf8');

function frontmatter(text: string): Map<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match?.[1], 'the skill starts with a frontmatter block');
  return new Map(match[1].split('\n').map((line) => {
    const separator = line.indexOf(': ');
    return [line.slice(0, separator), line.slice(separator + 2)];
  }));
}

function shellWords(line: string): string[] {
  const words: string[] = [];
  for (const [, quoted, plain] of line.matchAll(/"([^"]*)"|(\S+)/g)) {
    if (plain === '<<' || plain?.startsWith('<<') === true) break;
    words.push(quoted ?? plain ?? '');
  }
  return words;
}

// Code lines and inline code both hold commands; <id> stands for an id the agent read from a response.
function vshellCommands(text: string): string[] {
  const fenced = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap(([, body]) => (body ?? '').split('\n'));
  const inline = [...text.matchAll(/`(vshell [^`]+)`/g)].map(([, command]) => command ?? '');
  return [...fenced, ...inline].filter((line) => line.startsWith('vshell ')).map((line) => line.replaceAll('<id>', '2'));
}

describe('the vsc-shell skill', () => {
  it('names itself after its directory and describes itself on one line', () => {
    const fields = frontmatter(skill);
    assert.equal(fields.get('name'), 'vsc-shell');
    const description = fields.get('description') ?? '';
    assert.match(description, /^"[^"\n]+"$/);
    assert.ok(description.length <= 1024, `description has ${String(description.length)} characters`);
  });

  it('only shows commands the CLI accepts', () => {
    const commands = vshellCommands(skill);
    assert.ok(commands.length >= 15, `found ${String(commands.length)} commands`);
    for (const command of commands) {
      const parsed = parseCommand(shellWords(command).slice(1));
      assert.ok(!('error' in parsed), `${command}: ${JSON.stringify(parsed)}`);
    }
  });
});
