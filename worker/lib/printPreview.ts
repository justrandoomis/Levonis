import { putMediaObject } from './mediaStorage';
import type { Env } from './types';

// Derived objects have no /files route of their own. Reads go through the
// original message's membership, deletion and file ownership checks.
export function chatPreviewKey(originalKey: string): string {
  return originalKey.replace(/^chat\//, 'chat-previews/') + '.lvm';
}

export async function writePrintPreview(
  env: Pick<Env, 'DB' | 'R2_PRIVATE' | 'R2_PUBLIC' | 'BUCKET'>,
  key: string,
  mesh: Uint8Array,
  ownerId: string,
  entityId: string,
  domain: 'print-requests' | 'chat'
) {
  await putMediaObject(
    env,
    { key, visibility: 'private', domain, mime: 'application/octet-stream', bytes: mesh.byteLength, ownerId, entityId },
    mesh,
    { httpMetadata: { contentType: 'application/octet-stream', cacheControl: 'private, no-store' } }
  );
}
