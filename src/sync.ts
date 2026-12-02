import { isDocumentModel, type DocumentModel } from './model';

export interface SyncEnvelope {
  app: 'nestline';
  formatVersion: 1;
  updatedAt: string;
  deviceId: string;
  document: DocumentModel;
}

export function wrapDocument(document: DocumentModel, updatedAt: string, deviceId: string): SyncEnvelope {
  return { app: 'nestline', formatVersion: 1, updatedAt, deviceId, document };
}

export function unwrapEnvelope(value: unknown): SyncEnvelope | null {
  if (!value || typeof value !== 'object') return null;
  const env = value as Partial<SyncEnvelope>;
  if (env.app !== 'nestline' || env.formatVersion !== 1) return null;
  if (typeof env.updatedAt !== 'string' || Number.isNaN(Date.parse(env.updatedAt))) return null;
  if (typeof env.deviceId !== 'string') return null;
  if (!isDocumentModel(env.document)) return null;
  return env as SyncEnvelope;
}

export type SyncDecision = 'use-remote' | 'use-local' | 'in-sync' | 'conflict';

/**
 * Decide which side wins at connect time.
 * - lastSyncedAt: updatedAt of the last state both sides agreed on (null = never synced).
 * - When both sides moved since lastSyncedAt, it is a conflict; the caller keeps the
 *   newer side as main and stores the older side as a conflict copy.
 */
export function decideSync(
  localUpdatedAt: string | null,
  remoteUpdatedAt: string | null,
  lastSyncedAt: string | null,
  localDirty: boolean = true,
): SyncDecision {
  if (!localDirty) {
    // Local content is identical to the last synced content: never overwrite remote.
    if (!remoteUpdatedAt || remoteUpdatedAt === lastSyncedAt) return 'in-sync';
    return 'use-remote';
  }
  if (!remoteUpdatedAt) return localUpdatedAt ? 'use-local' : 'in-sync';
  if (!localUpdatedAt) return 'use-remote';
  if (localUpdatedAt === remoteUpdatedAt) return 'in-sync';
  if (lastSyncedAt) {
    const localChanged = localUpdatedAt !== lastSyncedAt;
    const remoteChanged = remoteUpdatedAt !== lastSyncedAt;
    if (localChanged && remoteChanged) return 'conflict';
    if (remoteChanged) return 'use-remote';
    if (localChanged) return 'use-local';
    return 'in-sync';
  }
  return Date.parse(remoteUpdatedAt) > Date.parse(localUpdatedAt) ? 'use-remote' : 'use-local';
}

export type UploadGuardDecision =
  | 'proceed'
  | 'in-sync'
  | 'pull-remote'
  | 'conflict-local-wins'
  | 'conflict-remote-wins';

/**
 * Last-line guard consulted immediately before any upload overwrites Drive.
 * A bare updatedAt comparison is not enough: a device that lost its sync
 * baseline (e.g. localStorage eviction on a phone) re-stamps old content
 * with "now", which would beat a genuinely newer remote. Therefore:
 * - a remote written by this same device never blocks an upload;
 * - identical content needs no upload at all;
 * - a remote that has not moved since lastSyncedAt never blocks an upload;
 * - an empty/initial local document never overwrites a non-empty remote;
 * - with no baseline, unseen remote changes from another device win and the
 *   caller preserves the local side as a conflict copy (never silently drops);
 * - with a baseline, when both sides moved, the newer updatedAt wins and the
 *   caller preserves the losing side as a conflict copy.
 */
export function guardUpload(params: {
  localDocument: DocumentModel;
  localUpdatedAt: string;
  localDirty: boolean;
  remote: SyncEnvelope | null;
  lastSyncedAt: string | null;
  ownDeviceId: string;
}): UploadGuardDecision {
  const { localDocument, localUpdatedAt, localDirty, remote, lastSyncedAt, ownDeviceId } = params;
  if (!remote) return 'proceed';
  if (remote.deviceId === ownDeviceId) return 'proceed';
  if (hashDocument(localDocument) === hashDocument(remote.document)) return 'in-sync';
  const remoteMoved = !lastSyncedAt || remote.updatedAt !== lastSyncedAt;
  if (!remoteMoved) return 'proceed';
  if (isEmptyDocument(localDocument) && !isEmptyDocument(remote.document)) return 'pull-remote';
  if (!lastSyncedAt) return localDirty ? 'conflict-remote-wins' : 'pull-remote';
  if (!localDirty) return 'pull-remote';
  return Date.parse(remote.updatedAt) > Date.parse(localUpdatedAt)
    ? 'conflict-remote-wins'
    : 'conflict-local-wins';
}

export function isEmptyDocument(document: DocumentModel): boolean {
  const root = document.nodes[document.rootId];
  return !root || root.children.length === 0;
}

/** Stable-enough content hash (djb2 over the JSON form) to detect real local changes. */
export function hashDocument(document: DocumentModel): string {
  const text = JSON.stringify(document);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36) + ':' + text.length;
}
