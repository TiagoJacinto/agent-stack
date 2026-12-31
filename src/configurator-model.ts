import {
  capabilityGraph,
  createFeatureSelection,
  featureCatalog,
  interactiveSelectionState,
  packageManagers,
  presetSelection,
  presets,
  resolveCapabilities,
  type FeatureSelection,
  type OptionalFeatureId,
  type PackageManager,
  type Preset,
} from "./catalog.js";
import {
  isInstruction,
  ratingNames,
  suggestions,
  type RatingName,
  type Ratings,
  type SuggestionId,
} from "./ratings.js";
import type { TreeSelectNode } from "./opentui/tree-select.js";

export const ratingValues = [0, 2.5, 5, 7.5, 10] as const;

export interface CatalogTreeNode extends TreeSelectNode<
  OptionalFeatureId | "core-typescript" | "core-pm"
> {
  readonly featureId?: OptionalFeatureId;
}

export function isPackageManager(value: string | undefined): value is PackageManager {
  return value !== undefined && (packageManagers as readonly string[]).includes(value);
}

export function isPreset(value: string | undefined): value is Preset {
  return value !== undefined && (presets as readonly string[]).includes(value);
}

export function lockReason(
  id: OptionalFeatureId,
  requested: readonly OptionalFeatureId[],
): string | undefined {
  const state = interactiveSelectionState(requested)[id];
  if (!state.locked) return undefined;
  try {
    const resolution = resolveCapabilities(capabilityGraph, requested);
    const requiredBy = resolution.dependencies[id]?.requiredBy ?? [];
    if (requiredBy.length > 0) return requiredBy.join(", ");
  } catch {
    // Incompatible requested sets still need a lock reason on the row.
  }
  const node = featureCatalog.find((feature) => feature.id === id);
  if (node?.parent) return `requires ${node.parent}`;
  if (node && node.dependencies.length > 0) return `requires ${node.dependencies.join(", ")}`;
  return "required by the current selection";
}

export function catalogTree(
  requested: readonly OptionalFeatureId[],
  packageManager: PackageManager,
): CatalogTreeNode[] {
  const resolved = createFeatureSelection(requested, packageManager).features;
  const state = interactiveSelectionState(requested);
  const childrenOf = (parent: string | null): CatalogTreeNode[] =>
    featureCatalog
      .filter((feature) => feature.parent === parent)
      .map((feature) => {
        const locked = state[feature.id]?.locked === true;
        const reason = locked ? lockReason(feature.id, requested) : undefined;
        return {
          value: feature.id,
          featureId: feature.id,
          label: feature.label,
          checked: resolved.includes(feature.id),
          locked,
          disabled: locked,
          ...(reason === undefined ? {} : { reason }),
          children: childrenOf(feature.id),
        };
      });

  return [
    {
      value: "core-typescript",
      label: "TypeScript + Node",
      checked: true,
      locked: true,
      disabled: true,
      reason: "every project",
    },
    {
      value: "core-pm",
      label: packageManager,
      checked: true,
      locked: true,
      disabled: true,
      reason: "package manager",
    },
    ...childrenOf(null),
  ];
}

export function toggleRequested(
  requested: readonly OptionalFeatureId[],
  id: OptionalFeatureId,
): OptionalFeatureId[] {
  const state = interactiveSelectionState(requested)[id];
  if (state.locked) return [...requested];
  return requested.includes(id) ? requested.filter((item) => item !== id) : [...requested, id];
}

export function suggestedFeatures(
  ratings: Ratings,
  without: readonly SuggestionId[],
): OptionalFeatureId[] {
  return suggestions(ratings)
    .filter(({ id }) => !without.includes(id))
    .map(({ id }) => (isInstruction(id) ? "agent-context" : id))
    .filter((id): id is OptionalFeatureId => featureCatalog.some((feature) => feature.id === id));
}

export function resolveConfiguratorSelection(options: {
  readonly preset: Preset | undefined;
  readonly selected: readonly OptionalFeatureId[];
  readonly packageManager: PackageManager;
  readonly ratings: Ratings;
  readonly without: readonly SuggestionId[];
}): FeatureSelection {
  if (options.preset !== undefined) {
    return presetSelection(options.preset, options.packageManager);
  }
  return createFeatureSelection(
    [...options.selected, ...suggestedFeatures(options.ratings, options.without)],
    options.packageManager,
  );
}

export function cycleValue<T>(values: readonly T[], current: T, direction: number): T {
  const index = values.indexOf(current);
  const next = (index + direction + values.length) % values.length;
  return values[next] ?? current;
}

export function cyclePreset(current: Preset | undefined, direction: number): Preset | undefined {
  const values: readonly (Preset | undefined)[] = [undefined, ...presets];
  const index = values.indexOf(current);
  const next = (index + direction + values.length) % values.length;
  return values[next];
}

export function cycleRating(current: number | undefined, direction: number): number | undefined {
  const values: readonly (number | undefined)[] = [undefined, ...ratingValues];
  const index = current === undefined ? 0 : values.indexOf(current);
  const start = index < 0 ? 0 : index;
  const next = start + direction;
  if (next < 0) return values[values.length - 1];
  return values[next % values.length];
}

export function formatRating(value: number | undefined): string {
  return value === undefined ? "skip" : String(value);
}

export function featureDetails(
  id: OptionalFeatureId | "core-typescript" | "core-pm" | undefined,
  requested: readonly OptionalFeatureId[],
  packageManager: PackageManager,
): readonly string[] {
  if (id === undefined) return ["Select a capability to see details."];
  if (id === "core-typescript") {
    return ["TypeScript + Node", "Required by every project.", "Always included."];
  }
  if (id === "core-pm") {
    return [
      packageManager,
      "Package manager for install and scripts.",
      "Change it in the settings row.",
    ];
  }
  const feature = featureCatalog.find((entry) => entry.id === id);
  if (feature === undefined) return [id];
  const state = interactiveSelectionState(requested)[id];
  const resolved = createFeatureSelection(requested, packageManager).features;
  const reason = lockReason(id, requested);
  return [
    feature.label,
    `id: ${feature.id}`,
    feature.parent === null ? "top-level capability" : `parent: ${feature.parent}`,
    feature.dependencies.length === 0
      ? "no extra dependencies"
      : `depends on: ${feature.dependencies.join(", ")}`,
    resolved.includes(feature.id) ? "currently included" : "currently omitted",
    state.locked ? `locked: ${reason ?? "required"}` : "space toggles this row",
    state.incompatible ? "incompatible with the current selection" : "compatible",
  ];
}

export { packageManagers, presets, ratingNames };
export type { OptionalFeatureId, PackageManager, Preset, RatingName, Ratings };
