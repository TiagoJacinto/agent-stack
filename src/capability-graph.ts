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
  const byId = new Map(immutableNodes.map((node) => [node.id, node] as const));
  return Object.freeze({ nodes: Object.freeze(immutableNodes), byId });
}

/** Resolve requested capabilities in stable topological order. */
export function resolveCapabilities(
  graph: CapabilityGraph,
  requested: readonly string[],
): CapabilityResolution {
  const uniqueRequested = [...new Set(requested)];
  uniqueRequested.forEach((id) => requireNode(graph, id));

  uniqueRequested.forEach((id, index) => {
    uniqueRequested.slice(index + 1).forEach((otherId) => {
      const node = requireNode(graph, id);
      const other = requireNode(graph, otherId);
      if (node.choiceGroup !== undefined && node.choiceGroup === other.choiceGroup) {
        throw incompatibilityError(node, other, `choiceGroup "${node.choiceGroup}"`);
      }
      if (node.incompatibleWith.includes(otherId) || other.incompatibleWith.includes(id)) {
        throw incompatibilityError(node, other, "incompatibleWith");
      }
    });
  });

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
  uniqueRequested.forEach((id) => visit(id));

  const resolved = graph.nodes.filter(({ id }) => resolvedIds.has(id)).map(({ id }) => id);
  resolved.forEach((id, index) => {
    resolved.slice(index + 1).forEach((otherId) => {
      const node = requireNode(graph, id);
      const other = requireNode(graph, otherId);
      if (node.incompatibleWith.includes(otherId) || other.incompatibleWith.includes(id)) {
        throw incompatibilityError(node, other, "incompatibleWith");
      }
      if (node.choiceGroup !== undefined && node.choiceGroup === other.choiceGroup) {
        throw incompatibilityError(node, other, `choiceGroup "${node.choiceGroup}"`);
      }
    });
  });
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
  const resolution = resolveCapabilities(graph, requested);
  const selected = new Set(resolution.resolved);
  return Object.fromEntries(
    graph.nodes.map((node) => {
      const isSelected = selected.has(node.id);
      const incompatible =
        !isSelected &&
        graph.nodes.some(
          (other) =>
            selected.has(other.id) &&
            (other.incompatibleWith.includes(node.id) ||
              (other.choiceGroup !== undefined && other.choiceGroup === node.choiceGroup)),
        );
      const locked = resolution.locked.includes(node.id);
      return [
        node.id,
        {
          id: node.id,
          selected: isSelected,
          locked,
          incompatible,
          disabled: locked || incompatible,
        },
      ];
    }),
  );
}

export const deriveInteractiveSelectionState = deriveCapabilitySelection;
export const deriveInteractiveState = deriveCapabilitySelection;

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
    `Capabilities "${first.id}" and "${second.id}" conflict by declared ${rule} rule. ` +
      (first.choiceGroup === "react-compiler"
        ? "React Compiler integrations are mutually exclusive."
        : ""),
  );
}
