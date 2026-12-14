import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { assignPaneId, emptyPaneIds, releasePaneId, retainPaneIds } from '../../src/domain/pane-ids';

describe('pane ids', () => {
  it('numbers panes from 1 in opening order', () => {
    const first = assignPaneId(emptyPaneIds, 'host:100');
    const second = assignPaneId(first.state, 'host:200');
    assert.equal(first.id, 1);
    assert.equal(second.id, 2);
  });

  it('gives a known pane the same id again', () => {
    const first = assignPaneId(emptyPaneIds, 'host:100');
    assert.deepEqual(assignPaneId(first.state, 'host:100'), first);
  });

  it('never reuses the id of a closed pane', () => {
    const first = assignPaneId(emptyPaneIds, 'host:100');
    const released = releasePaneId(first.state, 'host:100');
    assert.equal(assignPaneId(released, 'host:300').id, 2);
    assert.equal(assignPaneId(released, 'host:100').id, 2);
  });

  it('forgets panes whose processes are gone without lowering the next id', () => {
    const first = assignPaneId(emptyPaneIds, 'host:100');
    const second = assignPaneId(first.state, 'process:200');
    const retained = retainPaneIds(second.state, (key) => key === 'host:100');
    assert.deepEqual(retained, { next: 3, assigned: { 'host:100': 1 } });
  });
});
