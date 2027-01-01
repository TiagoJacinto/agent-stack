import {
  capabilityGraph,
  createFeatureSelection,
  featureCatalog,
  interactiveSelectionState,
  linterFeatures,
  packageManagers,
  combinedPresetSelection,
  combinedRequested,
  parsePresetList,
  presets,
  strictnessLevels,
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
  type Suggestion,
  type SuggestionId,
} from "./ratings.js";
import type { TreeSelectNode } from "./opentui/tree-select.js";

export const ratingValues = [0, 2.5, 5, 7.5, 10] as const;

export interface CatalogTreeNode extends TreeSelectNode<
  OptionalFeatureId | "core-typescript" | "core-pm"
> {
  readonly featureId?: OptionalFeatureId;
  readonly origin?: string;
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
    if (requiredBy.length > 0)
      return requiredBy
        .map((id) => featureCatalog.find((item) => item.id === id)?.label)
        .join(", ");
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
  ratings: Ratings = {},
  without: readonly SuggestionId[] = [],
  _packageManagerLabel: string = packageManager,
  origins: Readonly<Record<string, string>> = {},
): CatalogTreeNode[] {
  const effective = effectiveRequested(requested, ratings, without);
  const resolved = resolvedFeatures(effective, packageManager);
  const state = interactiveSelectionState(effective);
  const childrenOf = (parent: string | null): CatalogTreeNode[] =>
    featureCatalog
      .filter((feature) => feature.parent === parent)
      .filter(() => parent === null || resolved.includes(parent as OptionalFeatureId))
      .map((feature) => {
        const locked = state[feature.id]?.locked === true;
        const reason = locked ? lockReason(feature.id, effective) : undefined;
        const origin = origins[feature.id];
        return {
          value: feature.id,
          featureId: feature.id,
          label: feature.label,
          checked: resolved.includes(feature.id),
          locked,
          disabled: locked,
          ...(reason === undefined ? {} : { reason }),
          ...(origin === undefined ? {} : { origin }),
          children: childrenOf(feature.id),
        };
      });

  return childrenOf(null);
}

export function toggleRequested(
  requested: readonly OptionalFeatureId[],
  id: OptionalFeatureId,
): OptionalFeatureId[] {
  const state = interactiveSelectionState(requested)[id];
  if (state.locked) return [...requested];
  if (requested.includes(id)) return requested.filter((item) => item !== id);
  return [...withoutChoiceGroupPeers(requested, id), id];
}

export function toggleConfiguratorChoice(options: {
  readonly selected: readonly OptionalFeatureId[];
  readonly declined: readonly SuggestionId[];
  readonly ratings: Ratings;
  readonly id: OptionalFeatureId;
}): { selected: OptionalFeatureId[]; declined: SuggestionId[] } {
  const effective = effectiveRequested(options.selected, options.ratings, options.declined);
  const state = interactiveSelectionState(effective)[options.id];
  if (state.locked) {
    return { selected: [...options.selected], declined: [...options.declined] };
  }
  const included =
    options.selected.includes(options.id) ||
    suggestedFeatures(options.ratings, options.declined).includes(options.id);
  if (included) {
    return {
      selected: options.selected.filter((item) => item !== options.id),
      declined: [
        ...new Set([...options.declined, ...suggestionIdsForFeature(options.ratings, options.id)]),
      ],
    };
  }
  return {
    selected: [...withoutChoiceGroupPeers(options.selected, options.id), options.id],
    declined: options.declined.filter(
      (id) => !suggestionIdsForFeature(options.ratings, options.id).includes(id),
    ),
  };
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
    const extra = options.selected.filter(
      (feature) => !combinedRequested([options.preset!]).includes(feature),
    );
    return combinedPresetSelection([options.preset], options.packageManager, extra);
  }
  const requested = effectiveRequested(options.selected, options.ratings, options.without);
  const selection = createFeatureSelection(requested, options.packageManager);
  if (requested.includes("ultracite") && !hasSelectedLinter(requested)) {
    const withDefaultBackend = createFeatureSelection(
      [...requested, "oxlint"],
      options.packageManager,
    );
    return { ...withDefaultBackend, requested: selection.requested };
  }
  return selection;
}

export function cycleValue<T>(values: readonly T[], current: T, direction: number): T {
  const index = values.indexOf(current);
  const next = (index + direction + values.length) % values.length;
  return values[next] ?? current;
}

export function cyclePreset(current: Preset | undefined, direction: number): Preset | undefined {
  const values: readonly (Preset | undefined)[] = [undefined, ...strictnessLevels];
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
  packageManagerLabel: string = packageManager,
): readonly string[] {
  if (id === undefined) return ["Select a capability to see details."];
  if (id === "core-typescript") {
    return ["TypeScript + Node", "Required by every project.", "Always included."];
  }
  if (id === "core-pm") {
    return [
      packageManagerLabel,
      "Package manager for install and scripts.",
      "Change it in the settings row.",
    ];
  }
  const feature = featureCatalog.find((entry) => entry.id === id);
  if (feature === undefined) return [id];
  const state = interactiveSelectionState(requested)[id];
  const resolved = resolvedFeatures(requested, packageManager);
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

function effectiveRequested(
  selected: readonly OptionalFeatureId[],
  ratings: Ratings,
  without: readonly SuggestionId[],
): OptionalFeatureId[] {
  return [...new Set([...selected, ...suggestedFeatures(ratings, without)])];
}

function resolvedFeatures(
  requested: readonly OptionalFeatureId[],
  packageManager: PackageManager,
): readonly string[] {
  try {
    return createFeatureSelection(requested, packageManager).features;
  } catch {
    return requested;
  }
}

function withoutChoiceGroupPeers(
  requested: readonly OptionalFeatureId[],
  id: OptionalFeatureId,
): OptionalFeatureId[] {
  const group = choiceGroupOf(id);
  if (group === undefined) return [...requested];
  return requested.filter((item) => choiceGroupOf(item) !== group);
}

function choiceGroupOf(id: OptionalFeatureId): string | undefined {
  const node = featureCatalog.find((feature) => feature.id === id);
  return node !== undefined && "choiceGroup" in node ? node.choiceGroup : undefined;
}

function hasSelectedLinter(selected: readonly OptionalFeatureId[]): boolean {
  return linterFeatures.some((linter) => selected.includes(linter));
}

function suggestionIdsForFeature(ratings: Ratings, id: OptionalFeatureId): SuggestionId[] {
  return suggestions(ratings)
    .filter((suggestion) => featureForSuggestion(suggestion) === id)
    .map((suggestion) => suggestion.id);
}

function featureForSuggestion(suggestion: Suggestion): OptionalFeatureId | undefined {
  const id = isInstruction(suggestion.id) ? "agent-context" : suggestion.id;
  return featureCatalog.some((feature) => feature.id === id)
    ? (id as OptionalFeatureId)
    : undefined;
}

export { combinedRequested, packageManagers, parsePresetList, presets, ratingNames };
export type { OptionalFeatureId, PackageManager, Preset, RatingName, Ratings };
