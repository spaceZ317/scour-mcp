import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { addItems, createProject, getProject, listProjects, removeItem, seedDemoProject, __testing } from '../projects/store.js';

beforeEach(() => __testing.reset());

test('projects are scoped to the account that created them', () => {
  createProject('designer-a@studio.com', { name: 'Calloway Residence' });
  createProject('designer-b@studio.com', { name: 'Hotel Verde' });

  assert.deepEqual(listProjects('designer-a@studio.com').map(p => p.name), ['Calloway Residence']);
  assert.deepEqual(listProjects('designer-b@studio.com').map(p => p.name), ['Hotel Verde']);
  assert.deepEqual(listProjects('nobody@studio.com'), []);
});

test('a project can be looked up by id or by name', () => {
  const project = createProject('designer@studio.com', { name: 'Calloway Residence' });

  assert.equal(getProject('designer@studio.com', project.id)?.id, project.id);
  assert.equal(getProject('designer@studio.com', 'calloway residence')?.id, project.id);
  assert.equal(getProject('designer@studio.com', 'no such project'), undefined);
});

test('adding the same piece to the same room raises quantity instead of duplicating', () => {
  const project = createProject('designer@studio.com', { name: 'Hotel Verde' });

  addItems('designer@studio.com', project.id, [{ piece_id: 'kestrel-low-sideboard', room: 'lobby', quantity: 2 }]);
  const second = addItems('designer@studio.com', project.id, [{ piece_id: 'kestrel-low-sideboard', room: 'lobby', quantity: 1 }]);

  assert.deepEqual(second.already_present, ['kestrel-low-sideboard']);
  assert.equal(second.project.items.length, 1);
  assert.equal(second.project.items[0]?.quantity, 3);
});

test('the same piece in two rooms is two line items', () => {
  const project = createProject('designer@studio.com', { name: 'Hotel Verde' });

  addItems('designer@studio.com', project.id, [
    { piece_id: 'kestrel-low-sideboard', room: 'lobby' },
    { piece_id: 'kestrel-low-sideboard', room: 'library' }
  ]);

  assert.equal(getProject('designer@studio.com', project.id)?.items.length, 2);
});

test('removing scoped to a room leaves the other room alone', () => {
  const project = createProject('designer@studio.com', { name: 'Hotel Verde' });
  addItems('designer@studio.com', project.id, [
    { piece_id: 'kestrel-low-sideboard', room: 'lobby' },
    { piece_id: 'kestrel-low-sideboard', room: 'library' }
  ]);

  const { removed, project: after } = removeItem('designer@studio.com', project.id, 'kestrel-low-sideboard', 'lobby');

  assert.equal(removed, true);
  assert.equal(after.items.length, 1);
  assert.equal(after.items[0]?.room, 'library');
});

test('removing without a room clears the piece from the whole project', () => {
  const project = createProject('designer@studio.com', { name: 'Hotel Verde' });
  addItems('designer@studio.com', project.id, [
    { piece_id: 'kestrel-low-sideboard', room: 'lobby' },
    { piece_id: 'kestrel-low-sideboard', room: 'library' }
  ]);

  const { project: after } = removeItem('designer@studio.com', project.id, 'kestrel-low-sideboard');
  assert.equal(after.items.length, 0);
});

test('removing something that is not there reports it rather than throwing', () => {
  const project = createProject('designer@studio.com', { name: 'Hotel Verde' });
  const { removed } = removeItem('designer@studio.com', project.id, 'fenwick-sideboard');
  assert.equal(removed, false);
});

test('writing to an unknown project is an error, not a silent no-op', () => {
  assert.throws(() => addItems('designer@studio.com', 'prj_nope', [{ piece_id: 'fenwick-sideboard' }]), /no project found/);
});

test('the demo project is seeded once and not re-seeded over the user', () => {
  seedDemoProject('designer@studio.com');
  const first = listProjects('designer@studio.com');
  assert.equal(first.length, 1);

  removeItem('designer@studio.com', first[0]!.id, 'fenwick-sideboard');
  seedDemoProject('designer@studio.com');

  const second = listProjects('designer@studio.com');
  assert.equal(second.length, 1, 'seeding again should not add a second project');
  assert.equal(second[0]?.items.length, 1, 'seeding again should not restore a removed piece');
});

test('updated_at moves when the project changes', async () => {
  const project = createProject('designer@studio.com', { name: 'Hotel Verde' });
  const before = project.updated_at;

  await new Promise(resolve => setTimeout(resolve, 2));
  addItems('designer@studio.com', project.id, [{ piece_id: 'fenwick-sideboard' }]);

  assert.notEqual(getProject('designer@studio.com', project.id)?.updated_at, before);
});
