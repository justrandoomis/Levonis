/**
 * A capture may be large and private. Route state holds only a one-use reference,
 * never a File, data URL or private upload key in browser history.
 */
let pending: { id: string; file: File; owner: string; expires: ReturnType<typeof setTimeout> } | null = null;

export function stageAssistPhoto(file: File, owner: string): string {
  const id = crypto.randomUUID();
  if (pending) clearTimeout(pending.expires);
  const expires = setTimeout(() => {
    if (pending?.id === id) pending = null;
  }, 60_000);
  pending = { id, file, owner, expires };
  return id;
}

export function takeAssistPhoto(id: unknown, owner: string): File | null {
  if (!pending || pending.id !== id) return null;
  const capture = pending;
  clearTimeout(capture.expires);
  pending = null;
  return capture.owner === owner ? capture.file : null;
}
