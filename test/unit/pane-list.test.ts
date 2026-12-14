import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { describePanes, type PaneIdentity } from '../../src/domain/pane-list';

const identities = new Map<number, PaneIdentity>([
  [100, { id: 1, captured: true }],
  [200, { id: 2, captured: false }],
]);
const identityOf = (processId: number): PaneIdentity | undefined => identities.get(processId);

describe('describePanes', () => {
  it('lists numbered panes with label, location, capture and focus', () => {
    const panes = describePanes({
      terminals: [
        { name: '1\u00a0·\u00a0Fix\u00a0login\u00a0bug', processId: 100, active: true },
        { name: '2', processId: 200, active: false },
      ],
      editorTabs: [{ label: '1\u00a0·\u00a0Fix\u00a0login\u00a0bug', column: 2 }],
      identityOf,
    });
    assert.deepEqual(panes, [
      { id: 1, label: '1 · Fix login bug', location: 'editor', column: 2, captured: true, focused: true },
      { id: 2, label: '2', location: 'panel', captured: false, focused: false },
    ]);
  });

  it('leaves out terminals without an id yet', () => {
    const panes = describePanes({ terminals: [{ name: 'bash', processId: 999, active: false }], editorTabs: [], identityOf });
    assert.deepEqual(panes, []);
  });

  it('reports an unknown location when two editor tabs share the label', () => {
    const panes = describePanes({
      terminals: [{ name: 'mine', processId: 100, active: false }],
      editorTabs: [
        { label: 'mine', column: 1 },
        { label: 'mine', column: 2 },
      ],
      identityOf,
    });
    assert.deepEqual(panes, [{ id: 1, label: 'mine', location: 'unknown', captured: true, focused: false }]);
  });
});
