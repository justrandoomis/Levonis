// glTF 2.0 node transforms are column-major. Resolve the active scene once
// so the same physical geometry feeds both measurement and the viewer.
interface Node {
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface Scene {
  nodes?: Node[];
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function transform(node: Node): number[] {
  if (node.matrix) {
    if (node.matrix.length !== 16 || !node.matrix.every(Number.isFinite)) throw new Error('Invalid node matrix');
    return node.matrix;
  }
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [a, b, c] = node.translation ?? [0, 0, 0];
  return [
    sx * (1 - 2 * (y * y + z * z)), sx * 2 * (x * y + z * w), sx * 2 * (x * z - y * w), 0,
    sy * 2 * (x * y - z * w), sy * (1 - 2 * (x * x + z * z)), sy * 2 * (y * z + x * w), 0,
    sz * 2 * (x * z + y * w), sz * 2 * (y * z - x * w), sz * (1 - 2 * (x * x + y * y)), 0,
    a, b, c, 1,
  ];
}

function multiply(parent: number[], local: number[]): number[] {
  const out = Array<number>(16).fill(0);
  for (let col = 0; col < 16; col += 4) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) out[col + row] += parent[4 * k + row] * local[col + k];
    }
  }
  if (!out.every(Number.isFinite)) throw new Error('Invalid node transform');
  return out;
}

export function gltfPlacements(scene: Scene, meshCount: number) {
  const nodes = scene.nodes ?? [];
  if (nodes.length > 10_000 || meshCount > 10_000) throw new Error('Too many nodes');
  if (!nodes.length) return Array.from({ length: meshCount }, (_, mesh) => ({ mesh, matrix: identity }));
  const seen = new Set<number>();
  const placements: Array<{ mesh: number; matrix: number[] }> = [];
  function visit(index: number, parent: number[], depth: number) {
    const node = nodes[index];
    if (!Number.isInteger(index) || !node || depth > 100 || seen.has(index)) throw new Error('Invalid scene');
    seen.add(index);
    const matrix = multiply(parent, transform(node));
    if (node.mesh !== undefined) {
      if (!Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshCount) throw new Error('Missing mesh');
      placements.push({ mesh: node.mesh, matrix });
    }
    for (const child of node.children ?? []) visit(child, matrix, depth + 1);
  }
  let roots = scene.scenes?.[scene.scene ?? 0]?.nodes;
  if (!roots) {
    const nested = new Set(nodes.flatMap((node) => node.children ?? []));
    roots = nodes.map((_, i) => i).filter(i => !nested.has(i));
  }
  for (const root of roots) visit(root, identity, 0);
  return placements;
}
