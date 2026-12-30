/** Preview meshes are centred Z-up millimetres. WebXR spaces are Y-up metres. */
export const METRES_PER_MM = 0.001;

/** Horizontal, upward-facing surfaces only. Reject walls and uncertain poses. */
export function surfacePosition(matrix: ArrayLike<number>, baseMm: number): [number, number, number] | null {
  const x = matrix[12], y = matrix[13], z = matrix[14];
  if (![x, y, z, baseMm, matrix[5]].every(Number.isFinite) || matrix[5] < 0.98) return null;
  return [x, y - baseMm * METRES_PER_MM, z];
}

/** Keep the part at physical size and vary only how far away it sits in VR. */
export function headsetPosition(matrix: ArrayLike<number>, radiusMm: number): [number, number, number] {
  const distance = Math.max(0.55, radiusMm * METRES_PER_MM * 2.75);
  const horizontal = Math.hypot(matrix[8], matrix[10]);
  const x = horizontal > 0.01 ? matrix[8] / horizontal : 0;
  const z = horizontal > 0.01 ? matrix[10] / horizontal : 1;
  return [matrix[12] - x * distance, matrix[13] - 0.12, matrix[14] - z * distance];
}
