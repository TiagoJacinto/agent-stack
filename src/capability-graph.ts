/** The presentation scope of a capability. */
export type CapabilityScope = "project" | "control-plane-template";

export interface CapabilityNode {
  readonly id: string;
  readonly label: string;
  readonly scope: CapabilityScope;
  readonly parent: string | null;
  readonly dependencies: readonly string[];
  readonly incompatibleWith: readonly string[];
  readonly choiceGroup?: string;
}

export interface CapabilityGraph {
  readonly nodes: readonly CapabilityNode[];
  readonly byId: ReadonlyMap<string, CapabilityNode>;
}

export interface CapabilityResolution {
  readonly requested: readonly string[];
  readonly resolved: readonly string[];
  readonly omitted: readonly string[];
  readonly locked: readonly string[];
  readonly dependencies: Readonly<Record<string, { readonly requiredBy: readonly string[] }>>;
}

export class CapabilityResolutionError extends Error {
  readonly code = "CAPABILITY_RESOLUTION_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "CapabilityResolutionError";
  }
}

export function createCapabilityGraph(nodes: readonly CapabilityNode[]): CapabilityGraph {
  const immutableNodes = nodes.map((node) =>
    Object.freeze({
      ...node,
      dependencies: Object.freeze([...node.dependencies]),
      incompatibleWith: Object.freeze([...node.incompatibleWith]),
    }),
  );
  const byId = new Map<string, CapabilityNode>();
  immutableNodes.forEach((node) => {
    if (byId.has(node.id)) {
      throw new CapabilityResolutionError(
        `Duplicate capability "${node.id}" declared in capability graph.`,
      );
    }
    byId.set(node.id, node);
  });
  return Object.freeze({ nodes: Object.freeze(immutableNodes), byId });
}

/** Resolve requested capabilities in stable topological order (catalog order tie-breaker). */
export function resolveCapabilities(
  graph: CapabilityGraph,
  requested: readonly string[],
): CapabilityResolution {
  const uniqueRequested = [...new Set(requested)];
  uniqueRequested.forEach((id) => requireNode(graph, id));
  assertNoConflicts(graph, uniqueRequested);

  const { resolvedIds, requiredBy } = collectClosure(graph, uniqueRequested);
  const resolved = topologicalSort(graph, resolvedIds);
  assertNoConflicts(graph, resolved);

  const dependencies = Object.fromEntries(
    resolved.flatMap((id) => {
      const reasons = requiredBy.get(id);
      return reasons === undefined
        ? []
        : [[id, { requiredBy: resolved.filter((candidate) => reasons.has(candidate)) }] as const];
    }),
  );
  return {
    requested: uniqueRequested,
    resolved,
    omitted: [],
    locked: resolved.filter((id) => !uniqueRequested.includes(id)),
    dependencies,
  };
}

export interface CapabilitySelectionState {
  readonly id: string;
  readonly selected: boolean;
  readonly locked: boolean;
  readonly incompatible: boolean;
  readonly disabled: boolean;
}

export function deriveCapabilitySelection(
  graph: CapabilityGraph,
  requested: readonly string[],
): Readonly<Record<string, CapabilitySelectionState>> {
  const uniqueRequested = [...new Set(requested)].filter((id) => graph.byId.has(id));
  const { selected, locked, baseValid } = safeSelectionSnapshot(graph, uniqueRequested);

  return Object.fromEntries(
    graph.nodes.map((node) => {
      const isSelected = selected.has(node.id);
      const isLocked = locked.has(node.id);
      const incompatible = isSelected
        ? !baseValid && conflictsWithAny(graph, node.id, [...selected])
        : baseValid
          ? !canAddCandidate(graph, uniqueRequested, node.id)
          : candidateClosureConflicts(graph, node.id, selected);
      return [
        node.id,
        {
          id: node.id,
          selected: isSelected,
          locked: isLocked,
          incompatible,
          disabled: isLocked || incompatible,
        },
      ];
    }),
  );
}

function collectClosure(
  graph: CapabilityGraph,
  requested: readonly string[],
): {
  readonly resolvedIds: ReadonlySet<string>;
  readonly requiredBy: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const resolvedIds = new Set<string>();
  const requiredBy = new Map<string, Set<string>>();
  const visiting = new Set<string>();

  const visit = (id: string, requiredById?: string): void => {
    const node = requireNode(graph, id);
    if (requiredById !== undefined) {
      const reasons = requiredBy.get(id) ?? new Set<string>();
      reasons.add(requiredById);
      requiredBy.set(id, reasons);
    }
    if (resolvedIds.has(id)) return;
    if (visiting.has(id)) {
      throw new CapabilityResolutionError(
        `Capability "${id}" has a dependency cycle declared by "dependencies".`,
      );
    }
    visiting.add(id);
    node.dependencies.forEach((dependency) => {
      if (!graph.byId.has(dependency)) {
        throw new CapabilityResolutionError(
          `Unknown capability "${dependency}" required by "${id}" via declared dependencies rule.`,
        );
      }
      visit(dependency, id);
    });
    visiting.delete(id);
    resolvedIds.add(id);
  };

  requested.forEach((id) => visit(id));
  return { resolvedIds, requiredBy };
}

function topologicalSort(
  graph: CapabilityGraph,
  resolvedIds: ReadonlySet<string>,
): readonly string[] {
  const catalogIndex = new Map(graph.nodes.map((node, index) => [node.id, index] as const));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  resolvedIds.forEach((id) => {
    const node = requireNode(graph, id);
    const deps = node.dependencies.filter((dependency) => resolvedIds.has(dependency));
    inDegree.set(id, deps.length);
    deps.forEach((dependency) => {
      const list = dependents.get(dependency) ?? [];
      list.push(id);
      dependents.set(dependency, list);
    });
  });

  const ready = [...resolvedIds]
    .filter((id) => (inDegree.get(id) ?? 0) === 0)
    .sort((a, b) => (catalogIndex.get(a) ?? 0) - (catalogIndex.get(b) ?? 0));
  const ordered: string[] = [];

  while (ready.length > 0) {
    const current = ready.shift();
    if (current === undefined) break;
    ordered.push(current);
    const nextDependents = dependents.get(current) ?? [];
    nextDependents.forEach((dependent) => {
      const remaining = (inDegree.get(dependent) ?? 0) - 1;
      inDegree.set(dependent, remaining);
      if (remaining === 0) {
        ready.push(dependent);
        ready.sort((a, b) => (catalogIndex.get(a) ?? 0) - (catalogIndex.get(b) ?? 0));
      }
    });
  }

  return ordered;
}

function assertNoConflicts(graph: CapabilityGraph, ids: readonly string[]): void {
  const pairs = ids.flatMap((id, index) =>
    ids
      .slice(index + 1)
      .map((otherId) => [requireNode(graph, id), requireNode(graph, otherId)] as const),
  );
  const conflict = pairs.find(
    ([node, other]) =>
      (node.choiceGroup !== undefined && node.choiceGroup === other.choiceGroup) ||
      node.incompatibleWith.includes(other.id) ||
      other.incompatibleWith.includes(node.id),
  );
  if (conflict === undefined) return;
  const [node, other] = conflict;
  if (node.choiceGroup !== undefined && node.choiceGroup === other.choiceGroup) {
    throw incompatibilityError(node, other, `choiceGroup "${node.choiceGroup}"`);
  }
  throw incompatibilityError(node, other, "incompatibleWith");
}

function safeSelectionSnapshot(
  graph: CapabilityGraph,
  uniqueRequested: readonly string[],
): {
  readonly selected: ReadonlySet<string>;
  readonly locked: ReadonlySet<string>;
  readonly baseValid: boolean;
} {
  try {
    const resolution = resolveCapabilities(graph, uniqueRequested);
    return {
      selected: new Set(resolution.resolved),
      locked: new Set(resolution.locked),
      baseValid: true,
    };
  } catch {
    const { resolvedIds } = collectClosure(graph, uniqueRequested);
    return {
      selected: resolvedIds,
      locked: new Set([...resolvedIds].filter((id) => !uniqueRequested.includes(id))),
      baseValid: false,
    };
  }
}

function canAddCandidate(
  graph: CapabilityGraph,
  uniqueRequested: readonly string[],
  candidateId: string,
): boolean {
  try {
    resolveCapabilities(graph, [...uniqueRequested, candidateId]);
    return true;
  } catch (error) {
    if (error instanceof CapabilityResolutionError) {
      return false;
    }
    throw error;
  }
}

function candidateClosureConflicts(
  graph: CapabilityGraph,
  candidateId: string,
  selected: ReadonlySet<string>,
): boolean {
  try {
    const { resolvedIds } = collectClosure(graph, [candidateId]);
    const selectedList = [...selected];
    return [...resolvedIds].some((id) => conflictsWithAny(graph, id, selectedList));
  } catch (error) {
    if (error instanceof CapabilityResolutionError) {
      return true;
    }
    throw error;
  }
}

function conflictsWithAny(
  graph: CapabilityGraph,
  candidateId: string,
  others: readonly string[],
): boolean {
  const candidate = requireNode(graph, candidateId);
  return others.some((otherId) => {
    if (otherId === candidateId) return false;
    const other = requireNode(graph, otherId);
    return (
      (candidate.choiceGroup !== undefined && candidate.choiceGroup === other.choiceGroup) ||
      candidate.incompatibleWith.includes(otherId) ||
      other.incompatibleWith.includes(candidateId)
    );
  });
}

function requireNode(graph: CapabilityGraph, id: string): CapabilityNode {
  const node = graph.byId.get(id);
  if (node === undefined) {
    throw new CapabilityResolutionError(
      `Unknown capability "${id}" declared by "requested" or "dependencies".`,
    );
  }
  return node;
}

function incompatibilityError(
  first: CapabilityNode,
  second: CapabilityNode,
  rule: string,
): CapabilityResolutionError {
  return new CapabilityResolutionError(
    `Capabilities "${first.id}" and "${second.id}" conflict by declared ${rule} rule.`,
  );
}
