/** Pure helpers that turn the flat subagent rows of one execution into a tree and honest totals. */
import type { Subagent, SubagentUsage } from '@agent-hub/domain';

/** One subagent with its direct children, in the depth-first order Run reported. */
export interface SubagentNode {
  item: Subagent;
  children: SubagentNode[];
}

/**
 * Links rows through their parent ids. A row whose parent is not listed (a shortened tree) or that sits on a
 * parent cycle is shown at the top level instead of being dropped, so no reported child disappears.
 */
export function subagentTree(items: readonly Subagent[]): SubagentNode[] {
  const nodes = new Map(items.map(item => [item.id, { item, children: [] as SubagentNode[] }]));
  const roots: SubagentNode[] = [];
  const reaches = (start: string, target: string) => {
    const seen = new Set<string>();
    for (let id: string | null = start; id && !seen.has(id); id = nodes.get(id)?.item.parentId ?? null) {
      if (id === target) return true;
      seen.add(id);
    }
    return false;
  };
  for (const node of nodes.values()) {
    const { parentId, id } = node.item;
    const parent = parentId && parentId !== id ? nodes.get(parentId) : undefined;
    if (parent && !reaches(parent.item.id, id)) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/** Counts every row of a forest. */
export function countNodes(nodes: readonly SubagentNode[]): number {
  return nodes.reduce((sum, node) => sum + 1 + countNodes(node.children), 0);
}

/**
 * Sums the token totals Run reported for the children. A child without a reported total makes the sum a lower bound,
 * and a missing total is never counted as zero.
 */
export function treeUsage(items: readonly Subagent[]): { totalTokens: number | null; complete: boolean } {
  let total: number | null = null;
  let complete = true;
  for (const { usage } of items) {
    if (!usage || usage.totalTokens === null) { complete = false; continue; }
    total = (total ?? 0) + usage.totalTokens;
    complete &&= usage.complete;
  }
  return { totalTokens: total, complete: complete && items.length > 0 };
}

/** The one total a single row shows: its reported total, or the sum of its parts when only those are known. */
export function usageTotal(usage: SubagentUsage | null): number | null {
  if (!usage) return null;
  if (usage.totalTokens !== null) return usage.totalTokens;
  const parts = [usage.inputTokens, usage.outputTokens];
  return parts.every(part => part !== null) ? parts.reduce<number>((sum, part) => sum + part!, 0) : null;
}
