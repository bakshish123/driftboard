import { contains, intersects, type Box } from './geometry.ts';

const CAPACITY = 12;
const MAX_DEPTH = 14;

interface Item {
  id: string;
  box: Box;
  node: Node;
}

class Node {
  readonly items = new Set<Item>();
  children: Node[] | null = null;
  constructor(
    readonly box: Box,
    readonly depth: number,
  ) {}
}

/**
 * Spatial index for "what is under the pointer" and "what is on screen".
 *
 * Each item sits in the smallest node that fully contains it, so an item lives in exactly
 * one place and moving it is a cheap remove and insert. The root doubles outwards when
 * something lands outside it, because a whiteboard has no edges.
 */
export class Quadtree {
  private root = new Node({ x: -2048, y: -2048, w: 4096, h: 4096 }, 0);
  private readonly items = new Map<string, Item>();

  get size(): number {
    return this.items.size;
  }

  set(id: string, box: Box): void {
    const existing = this.items.get(id);
    if (existing) {
      existing.box = box;
      // Dragging mostly stays inside one node, where no restructuring is needed.
      if (!existing.node.children && contains(existing.node.box, box)) return;
      existing.node.items.delete(existing);
      this.insert(existing);
      return;
    }
    const item: Item = { id, box, node: this.root };
    this.items.set(id, item);
    this.insert(item);
  }

  delete(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    item.node.items.delete(item);
    this.items.delete(id);
  }

  query(area: Box): string[] {
    const found: string[] = [];
    const stack = [this.root];
    while (stack.length) {
      const node = stack.pop()!;
      for (const item of node.items) if (intersects(item.box, area)) found.push(item.id);
      if (node.children) for (const child of node.children) if (intersects(child.box, area)) stack.push(child);
    }
    return found;
  }

  private insert(item: Item): void {
    while (!contains(this.root.box, item.box)) this.expand(item.box);
    let node = this.root;
    for (;;) {
      if (!node.children && node.items.size >= CAPACITY && node.depth < MAX_DEPTH) this.split(node);
      const child = node.children?.find((c) => contains(c.box, item.box));
      if (!child) break;
      node = child;
    }
    node.items.add(item);
    item.node = node;
  }

  private split(node: Node): void {
    node.children = quarters(node.box).map((box) => new Node(box, node.depth + 1));
    for (const item of node.items) {
      const child = node.children.find((c) => contains(c.box, item.box));
      if (!child) continue;
      node.items.delete(item);
      child.items.add(item);
      item.node = child;
    }
  }

  private expand(towards: Box): void {
    const { x, y, w, h } = this.root.box;
    const box = { x: towards.x < x ? x - w : x, y: towards.y < y ? y - h : y, w: w * 2, h: h * 2 };
    // Depth counts down from the original root so existing nodes keep theirs.
    const root = new Node(box, this.root.depth - 1);
    root.children = quarters(box).map((quarter) =>
      quarter.x === x && quarter.y === y ? this.root : new Node(quarter, this.root.depth),
    );
    this.root = root;
  }
}

function quarters({ x, y, w, h }: Box): Box[] {
  const [hw, hh] = [w / 2, h / 2];
  return [
    { x, y, w: hw, h: hh },
    { x: x + hw, y, w: hw, h: hh },
    { x, y: y + hh, w: hw, h: hh },
    { x: x + hw, y: y + hh, w: hw, h: hh },
  ];
}
