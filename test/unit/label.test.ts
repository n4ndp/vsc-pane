import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { activity, folderOf, paneIdOfLabel, paneLabel, programOf } from '../../src/domain/label';

const claude = programOf('claude');
const bash = programOf('bash');
const npm = programOf('npm');

describe('activity', () => {
  it('keeps what the program says it is doing', () => {
    assert.equal(activity('Fix login bug', claude), 'Fix login bug');
  });

  it('drops control characters and leading glyphs', () => {
    assert.equal(activity('\u0007✳ Fix login bug', claude), 'Fix login bug');
  });

  it('drops paths', () => {
    assert.equal(activity('npm run dev ~/web /tmp/cache', npm), 'npm run dev');
  });

  it('drops the program name before or after a dash', () => {
    assert.equal(activity('claude - Fix login bug', claude), 'Fix login bug');
    assert.equal(activity('Fix login bug — Claude', claude), 'Fix login bug');
  });

  it('ignores shell prompts', () => {
    assert.equal(activity('n4ndp@comodOS:~/Proyectos/vsc-pane', bash), '');
    assert.equal(activity('n4ndp@comodOS: ~/Proyectos/vsc-pane', bash), '');
  });

  it('ignores generic names and the program name', () => {
    assert.equal(activity('bash', bash), '');
    assert.equal(activity('Claude Code', claude), '');
    assert.equal(activity('npm', npm), '');
  });

  it('ignores "<shell> in <folder>"', () => {
    assert.equal(activity('zsh in vsc-pane', bash), '');
  });
});

describe('folderOf', () => {
  it('is the last path segment', () => {
    assert.equal(folderOf('/home/n4ndp/Proyectos/vsc-pane/', '/home/n4ndp'), 'vsc-pane');
  });

  it('is empty at home', () => {
    assert.equal(folderOf('/home/n4ndp/', '/home/n4ndp'), '');
  });
});

describe('paneLabel', () => {
  const home = '/home/n4ndp';

  it('joins id, activity and folder', () => {
    assert.equal(paneLabel({ id: 2, title: 'Fix login bug', program: claude, cwd: `${home}/Proyectos/vsc-pane`, home }), '2 · Fix login bug · vsc-pane');
  });

  it('names a program without a title after the program', () => {
    assert.equal(paneLabel({ id: 3, title: '', program: npm, cwd: `${home}/web`, home }), '3 · npm · web');
  });

  it('names an idle shell after its folder, once', () => {
    assert.equal(paneLabel({ id: 1, title: 'n4ndp@comodOS:~/Proyectos/vsc-pane', program: bash, cwd: `${home}/Proyectos/vsc-pane`, home }), '1 · vsc-pane');
  });

  it('names an idle shell at home after the shell', () => {
    assert.equal(paneLabel({ id: 1, title: '', program: bash, cwd: home, home }), '1 · bash');
  });

  it('names an agent without a title after its folder', () => {
    assert.equal(paneLabel({ id: 4, title: 'Claude Code', program: claude, cwd: `${home}/Proyectos/vsc-pane`, home }), '4 · vsc-pane');
  });
});

describe('programOf', () => {
  it('classifies shells and agents', () => {
    assert.deepEqual(programOf('zsh'), { name: 'zsh', shell: true, agent: false });
    assert.deepEqual(programOf('claude'), { name: 'claude', shell: false, agent: true });
    assert.deepEqual(programOf('npm'), { name: 'npm', shell: false, agent: false });
  });

  it('reads the name from a process path or a login shell', () => {
    assert.equal(programOf('/usr/bin/zsh').name, 'zsh');
    assert.equal(programOf('-bash').name, 'bash');
  });
});

describe('paneIdOfLabel', () => {
  it('reads the id a label starts with, as published with no-break spaces', () => {
    assert.equal(paneIdOfLabel('2\u00a0·\u00a0Fix login bug\u00a0·\u00a0vsc-pane'), 2);
    assert.equal(paneIdOfLabel('12 · npm · web'), 12);
    assert.equal(paneIdOfLabel('7'), 7);
  });

  it('gives undefined for a label without a leading id', () => {
    assert.equal(paneIdOfLabel('bash'), undefined);
    assert.equal(paneIdOfLabel('2fa · x'), undefined);
  });
});
