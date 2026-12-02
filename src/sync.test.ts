import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type DocumentModel } from './model';
import { decideSync, guardUpload, hashDocument, unwrapEnvelope, wrapDocument } from './sync';

function docWith(text: string): DocumentModel {
  const doc = createEmptyDocument();
  const root = doc.nodes[doc.rootId];
  const childId = `child-${text}`;
  return {
    ...doc,
    nodes: {
      ...doc.nodes,
      [doc.rootId]: { ...root, children: [childId] },
      [childId]: { id: childId, text, note: '', collapsed: false, children: [] },
    },
  };
}

const t1 = '2026-11-26T00:00:00.000Z';
const t2 = '2026-11-26T01:00:00.000Z';
const t3 = '2026-11-26T02:00:00.000Z';

describe('sync envelope', () => {
  it('round-trips a document', () => {
    const doc = createEmptyDocument();
    const env = wrapDocument(doc, t1, 'device-a');
    expect(unwrapEnvelope(JSON.parse(JSON.stringify(env)))).toEqual(env);
  });
  it('rejects foreign payloads', () => {
    expect(unwrapEnvelope(null)).toBeNull();
    expect(unwrapEnvelope({ app: 'other', formatVersion: 1, updatedAt: t1, deviceId: 'x', document: createEmptyDocument() })).toBeNull();
    expect(unwrapEnvelope({ app: 'nestline', formatVersion: 1, updatedAt: 'not-a-date', deviceId: 'x', document: createEmptyDocument() })).toBeNull();
  });
});

describe('decideSync', () => {
  it('uploads when remote is missing', () => {
    expect(decideSync(t1, null, null)).toBe('use-local');
    expect(decideSync(null, null, null)).toBe('in-sync');
  });
  it('downloads when local has never been stamped', () => {
    expect(decideSync(null, t1, null)).toBe('use-remote');
  });
  it('is in sync when timestamps match', () => {
    expect(decideSync(t2, t2, t1)).toBe('in-sync');
  });
  it('follows the side that changed since the last sync', () => {
    expect(decideSync(t1, t2, t1)).toBe('use-remote');
    expect(decideSync(t2, t1, t1)).toBe('use-local');
  });
  it('flags a conflict when both sides changed since the last sync', () => {
    expect(decideSync(t2, t3, t1)).toBe('conflict');
    expect(decideSync(t3, t2, t1)).toBe('conflict');
  });
  it('never overwrites remote when local content is unchanged since the last sync', () => {
    expect(decideSync(t3, t2, t1, false)).toBe('use-remote');
    expect(decideSync(t3, t1, t1, false)).toBe('in-sync');
    expect(decideSync(t3, null, null, false)).toBe('in-sync');
  });
  it('without a sync baseline, the newer timestamp wins', () => {
    expect(decideSync(t1, t2, null)).toBe('use-remote');
    expect(decideSync(t2, t1, null)).toBe('use-local');
  });
});

describe('guardUpload', () => {
  const mine = 'device-me';
  const other = 'device-other';
  it('proceeds when there is no remote or the remote is our own write', () => {
    const local = docWith('a');
    expect(guardUpload({ localDocument: local, localUpdatedAt: t2, localDirty: true, remote: null, lastSyncedAt: null, ownDeviceId: mine })).toBe('proceed');
    expect(guardUpload({ localDocument: local, localUpdatedAt: t2, localDirty: true, remote: wrapDocument(docWith('b'), t3, mine), lastSyncedAt: null, ownDeviceId: mine })).toBe('proceed');
  });
  it('needs no upload when the content already matches the remote', () => {
    const shared = docWith('same');
    expect(guardUpload({ localDocument: shared, localUpdatedAt: t3, localDirty: true, remote: wrapDocument(shared, t2, other), lastSyncedAt: null, ownDeviceId: mine })).toBe('in-sync');
  });
  it('proceeds when the remote has not moved since the last sync', () => {
    expect(guardUpload({ localDocument: docWith('a'), localUpdatedAt: t2, localDirty: true, remote: wrapDocument(docWith('b'), t1, other), lastSyncedAt: t1, ownDeviceId: mine })).toBe('proceed');
  });
  it('pulls the remote when local is clean and the remote moved', () => {
    expect(guardUpload({ localDocument: docWith('a'), localUpdatedAt: t1, localDirty: false, remote: wrapDocument(docWith('b'), t3, other), lastSyncedAt: t1, ownDeviceId: mine })).toBe('pull-remote');
  });
  it('never lets an empty initial document overwrite a real remote (new device)', () => {
    expect(guardUpload({ localDocument: createEmptyDocument(), localUpdatedAt: t3, localDirty: true, remote: wrapDocument(docWith('real'), t2, other), lastSyncedAt: null, ownDeviceId: mine })).toBe('pull-remote');
  });
  it('never lets a baseline-less stale device overwrite the remote, even with a fresher stamp', () => {
    // Regression test for the 2026-12-02 incident: the phone re-stamped its old
    // content with "now" after losing its sync baseline, so its updatedAt (t3)
    // is newer than the remote (t2) — the remote must still win and the local
    // side must be preserved as a conflict copy by the caller.
    expect(guardUpload({ localDocument: docWith('stale'), localUpdatedAt: t3, localDirty: true, remote: wrapDocument(docWith('fresh'), t2, other), lastSyncedAt: null, ownDeviceId: mine })).toBe('conflict-remote-wins');
  });
  it('with a baseline, the newer side wins a two-sided change', () => {
    expect(guardUpload({ localDocument: docWith('a'), localUpdatedAt: t2, localDirty: true, remote: wrapDocument(docWith('b'), t3, other), lastSyncedAt: t1, ownDeviceId: mine })).toBe('conflict-remote-wins');
    expect(guardUpload({ localDocument: docWith('a'), localUpdatedAt: t3, localDirty: true, remote: wrapDocument(docWith('b'), t2, other), lastSyncedAt: t1, ownDeviceId: mine })).toBe('conflict-local-wins');
  });
});

describe('hashDocument', () => {
  it('is stable for identical content and changes with content', () => {
    const a = createEmptyDocument();
    const b = JSON.parse(JSON.stringify(a)) as typeof a;
    expect(hashDocument(a)).toBe(hashDocument(b));
    const c = { ...a, nodes: { ...a.nodes, [a.rootId]: { ...a.nodes[a.rootId], text: 'x' } } };
    expect(hashDocument(c)).not.toBe(hashDocument(a));
  });
});
