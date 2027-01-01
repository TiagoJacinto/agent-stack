import type { RatingRecord } from "./ratings.js";
import {
  createCapabilityGraph,
  deriveCapabilitySelection,
  resolveCapabilities,
  CapabilityResolutionError,
  type CapabilityGraph,
  type CapabilityNode,
  type CapabilitySelectionState,
} from "./capability-graph.js";

export { CapabilityResolutionError, resolveCapabilities } from "./capability-graph.js";
export type {
  CapabilityGraph,
  CapabilityNode,
  CapabilitySelectionState,
} from "./capability-graph.js";

export const strictnessLevels = ["minimum", "low", "medium", "high", "maximum"] as const;

export type StrictnessLevel = (typeof strictnessLevels)[number];

export const includePresets = ["web-app", "control-plane", "ui-kit", "browser-tests"] as const;

export type IncludePreset = (typeof includePresets)[number];

export const presets = [...strictnessLevels, ...includePresets] as const;

export type Preset = (typeof presets)[number];

export const packageManagers = ["pnpm", "bun"] as const;

export type PackageManager = (typeof packageManagers)[number];

export const packageManagerVersions: Readonly<Record<PackageManager, string>> = {
  pnpm: "10.11.0",
  bun: "1.3.14",
};

export const coreFeatures = ["typescript-node-pnpm", "obvious-scripts"] as const;

export const featureCatalog = [
  {
    id: "oxfmt",
    label: "Formatting",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "oxlint",
    label: "Linting",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "anti-slop",
    label: "Anti-slop",
    scope: "project",
    parent: "oxlint",
    dependencies: ["oxlint"],
    incompatibleWith: [],
  },
  {
    id: "anti-slop-effect",
    label: "Anti-slop Effect",
    scope: "project",
    parent: "anti-slop",
    dependencies: ["anti-slop"],
    incompatibleWith: [],
  },
  {
    id: "strict-lint",
    label: "Strict linting",
    scope: "project",
    parent: null,
    dependencies: ["oxlint"],
    incompatibleWith: [],
  },
  {
    id: "eslint",
    label: "ESLint",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "ultracite",
    label: "Ultracite",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "strict-types",
    label: "Strict types",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "typed-errors",
    label: "Typed errors",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "vitest",
    label: "Unit testing",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "property-testing",
    label: "Property-based testing",
    scope: "project",
    parent: null,
    dependencies: ["vitest"],
    incompatibleWith: [],
  },
  {
    id: "state-machine-testing",
    label: "State-machine testing",
    scope: "project",
    parent: null,
    dependencies: ["vitest"],
    incompatibleWith: [],
  },
  {
    id: "mutation-testing",
    label: "Mutation testing",
    scope: "project",
    parent: null,
    dependencies: ["vitest"],
    incompatibleWith: [],
  },
  {
    id: "agent-context",
    label: "Agent context",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "github-actions",
    label: "GitHub Actions",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "gitleaks",
    label: "Secret scanning",
    scope: "project",
    parent: null,
    dependencies: ["github-actions"],
    incompatibleWith: [],
  },
  {
    id: "dependency-audit",
    label: "Dependency auditing",
    scope: "project",
    parent: null,
    dependencies: ["github-actions"],
    incompatibleWith: [],
  },
  {
    id: "vite-react",
    label: "Vite + React",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "react-compiler-babel",
    label: "React Compiler (Babel)",
    scope: "project",
    parent: "vite-react",
    dependencies: ["vite-react"],
    incompatibleWith: ["react-compiler-oxc"],
    choiceGroup: "react-compiler",
  },
  {
    id: "react-compiler-oxc",
    label: "React Compiler (Oxc, experimental)",
    scope: "project",
    parent: "vite-react",
    dependencies: ["vite-react"],
    incompatibleWith: ["react-compiler-babel"],
    choiceGroup: "react-compiler",
  },
  {
    id: "control-plane-template",
    label: "Control-plane template",
    scope: "project",
    parent: null,
    dependencies: ["vite-react"],
    incompatibleWith: [],
  },
  {
    id: "control-plane-overview",
    label: "Overview",
    scope: "control-plane-template",
    parent: "control-plane-template",
    dependencies: ["control-plane-template"],
    incompatibleWith: [],
  },
  {
    id: "control-plane-health",
    label: "Health",
    scope: "control-plane-template",
    parent: "control-plane-template",
    dependencies: ["control-plane-template"],
    incompatibleWith: [],
  },
  {
    id: "control-plane-configuration",
    label: "Configuration",
    scope: "control-plane-template",
    parent: "control-plane-template",
    dependencies: ["control-plane-template"],
    incompatibleWith: [],
  },
  {
    id: "control-plane-operations",
    label: "Operations",
    scope: "control-plane-template",
    parent: "control-plane-template",
    dependencies: ["control-plane-template"],
    incompatibleWith: [],
  },
  {
    id: "control-plane-diagnostics",
    label: "Diagnostics",
    scope: "control-plane-template",
    parent: "control-plane-template",
    dependencies: ["control-plane-template"],
    incompatibleWith: [],
  },
  {
    id: "control-plane-self-test",
    label: "Self-test",
    scope: "control-plane-template",
    parent: "control-plane-template",
    dependencies: ["control-plane-template"],
    incompatibleWith: [],
  },
  {
    id: "tailwind",
    label: "Tailwind",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "radix-ui",
    label: "Radix UI",
    scope: "project",
    parent: null,
    dependencies: ["tailwind"],
    incompatibleWith: [],
  },
  {
    id: "shadcn-ui",
    label: "shadcn/ui",
    scope: "project",
    parent: null,
    dependencies: ["radix-ui"],
    incompatibleWith: [],
  },
  {
    id: "playwright",
    label: "Playwright",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "testing-library",
    label: "Testing Library",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "axe-checks",
    label: "axe accessibility checks",
    scope: "project",
    parent: null,
    dependencies: ["testing-library"],
    incompatibleWith: [],
  },
] as const satisfies readonly CapabilityNode[];

export const capabilityGraph: CapabilityGraph = createCapabilityGraph(featureCatalog);

export type OptionalFeatureId = (typeof featureCatalog)[number]["id"];
export type CoreFeatureId = "typescript-node-pnpm" | "typescript-node-bun" | "obvious-scripts";
export type FeatureId = CoreFeatureId | OptionalFeatureId;

export const linterFeatures = ["oxlint", "eslint"] as const;
export type LinterFeatureId = (typeof linterFeatures)[number];

export interface PresetFeatureSelection {
  readonly mode: "preset";
  /** The strictness level, when one was chosen. */
  readonly preset?: StrictnessLevel | undefined;
  readonly presets: readonly Preset[];
  readonly packageManager: PackageManager;
  /** Present only when the project was rated. */
  readonly rating?: RatingRecord | undefined;
  readonly requested: readonly OptionalFeatureId[];
  readonly features: readonly FeatureId[];
  readonly omitted: readonly OptionalFeatureId[];
}

export interface CustomFeatureSelection {
  readonly mode: "features";
  readonly presets?: readonly Preset[] | undefined;
  readonly packageManager: PackageManager;
  /** Present only when the project was rated. */
  readonly rating?: RatingRecord | undefined;
  readonly requested: readonly OptionalFeatureId[];
  readonly features: readonly FeatureId[];
  readonly omitted: readonly OptionalFeatureId[];
}

export type FeatureSelection = PresetFeatureSelection | CustomFeatureSelection;

export type ShippingGate = string;

export interface SelectionWarning {
  readonly id: "ultracite-anti-slop-effect";
  readonly message: string;
  readonly omitted: readonly OptionalFeatureId[];
}

const minimumFeatures: readonly OptionalFeatureId[] = [
  "oxfmt",
  "oxlint",
  "anti-slop",
  "ultracite",
  "vitest",
  "agent-context",
  "github-actions",
  "gitleaks",
  "dependency-audit",
];

const lowFeatures: readonly OptionalFeatureId[] = [...minimumFeatures, "strict-types"];

const mediumFeatures: readonly OptionalFeatureId[] = [...lowFeatures, "strict-lint"];

const highFeatures: readonly OptionalFeatureId[] = [
  ...mediumFeatures,
  "typed-errors",
  "property-testing",
  "mutation-testing",
];

const maximumFeatures: readonly OptionalFeatureId[] = [...highFeatures, "state-machine-testing"];

const includeFeatures: Readonly<Record<IncludePreset, readonly OptionalFeatureId[]>> = {
  "web-app": ["vite-react"],
  "control-plane": [
    "vite-react",
    "control-plane-template",
    "control-plane-overview",
    "control-plane-health",
    "control-plane-configuration",
    "control-plane-operations",
    "control-plane-diagnostics",
    "control-plane-self-test",
  ],
  "ui-kit": ["vite-react", "tailwind", "radix-ui", "shadcn-ui"],
  "browser-tests": ["playwright", "testing-library", "axe-checks"],
};

const featuresByPreset: Readonly<Record<Preset, readonly OptionalFeatureId[]>> = {
  minimum: minimumFeatures,
  low: lowFeatures,
  medium: mediumFeatures,
  high: highFeatures,
  maximum: maximumFeatures,
  ...includeFeatures,
};

const shippingGatesByPreset: Readonly<Record<StrictnessLevel, readonly ShippingGate[]>> = {
  minimum: [
    "successful build",
    "formatting and linting",
    "type checking",
    "existing tests",
    "secret scanning",
    "dependency auditing",
    "narrow change scope",
    "basic agent compute budget",
  ],
  low: [
    "successful build",
    "formatting and linting",
    "type checking",
    "existing tests",
    "secret scanning",
    "dependency auditing",
    "narrow change scope",
    "basic agent compute budget",
    "changed-behavior unit tests",
    "basic input and error handling",
    "dead-code and simple complexity/file-size limits",
  ],
  medium: [
    "successful build",
    "formatting and linting",
    "type checking",
    "existing tests",
    "secret scanning",
    "dependency auditing",
    "narrow change scope",
    "basic agent compute budget",
    "changed-behavior unit tests",
    "basic input and error handling",
    "dead-code and simple complexity/file-size limits",
    "changed-code coverage, SAST, and contract checks",
    "UI accessibility and performance smoke tests",
    "duplication limits and reviewable diff explanation",
  ],
  high: [
    "successful build",
    "formatting and linting",
    "type checking",
    "existing tests",
    "secret scanning",
    "dependency auditing",
    "narrow change scope",
    "basic agent compute budget",
    "changed-behavior unit tests",
    "basic input and error handling",
    "dead-code and simple complexity/file-size limits",
    "changed-code coverage, SAST, and contract checks",
    "UI accessibility and performance smoke tests",
    "duplication limits and reviewable diff explanation",
    "property tests and mutation testing for critical modules",
    "end-to-end, load, failure, retry, and concurrency tests",
    "WCAG, license/SBOM, architecture, and strict complexity checks",
  ],
  maximum: [
    "successful build",
    "formatting and linting",
    "type checking",
    "existing tests",
    "secret scanning",
    "dependency auditing",
    "narrow change scope",
    "basic agent compute budget",
    "changed-behavior unit tests",
    "basic input and error handling",
    "dead-code and simple complexity/file-size limits",
    "changed-code coverage, SAST, and contract checks",
    "UI accessibility and performance smoke tests",
    "duplication limits and reviewable diff explanation",
    "property tests and mutation testing for critical modules",
    "end-to-end, load, failure, retry, and concurrency tests",
    "WCAG, license/SBOM, architecture, and strict complexity checks",
    "adversarial trust-boundary fuzzing and DAST checks",
    "stress/soak, compatibility-matrix, and chaos checks",
    "provenance/signing, critical-surface reviews, formal verification where justified, and independent approval",
  ],
};

export const minimumSelection: PresetFeatureSelection = makePresetSelection(
  "minimum",
  minimumFeatures,
);

export const lowSelection: PresetFeatureSelection = makePresetSelection("low", lowFeatures);

export const mediumSelection: PresetFeatureSelection = makePresetSelection(
  "medium",
  mediumFeatures,
);

export const highSelection: PresetFeatureSelection = makePresetSelection("high", highFeatures);

export const maximumSelection: PresetFeatureSelection = makePresetSelection(
  "maximum",
  maximumFeatures,
);

export function isStrictnessLevel(value: string): value is StrictnessLevel {
  return (strictnessLevels as readonly string[]).includes(value);
}

export function isPresetName(value: string): value is Preset {
  return (presets as readonly string[]).includes(value);
}

export function parsePresetList(value: string): readonly Preset[] {
  const names = [
    ...new Set(
      value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0),
    ),
  ];
  if (names.length === 0) {
    throw new Error(`Unknown preset "${value}". Available presets: ${presets.join(", ")}.`);
  }
  const unknown = names.find((name) => !isPresetName(name));
  if (unknown !== undefined) {
    throw new Error(`Unknown preset "${unknown}". Available presets: ${presets.join(", ")}.`);
  }
  const levels = names.filter(isStrictnessLevel);
  if (levels.length > 1) {
    throw new Error(
      `Two strictness levels cannot be combined: ${levels.join(", ")}. Pick one of ${strictnessLevels.join(", ")}.`,
    );
  }
  return names as Preset[];
}

export function presetFeatures(preset: Preset): readonly OptionalFeatureId[] {
  return featuresByPreset[preset];
}

export function combinedRequested(
  chosen: readonly Preset[],
  extra: readonly OptionalFeatureId[] = [],
  omitted: readonly OptionalFeatureId[] = [],
): readonly OptionalFeatureId[] {
  const omittedSet = new Set<string>(omitted);
  return unique([...chosen.flatMap((preset) => featuresByPreset[preset]), ...extra]).filter(
    (feature) => !omittedSet.has(feature),
  );
}

export function presetSelection(
  preset: Preset,
  packageManager: PackageManager = "pnpm",
): PresetFeatureSelection {
  return combinedPresetSelection([preset], packageManager);
}

export function combinedPresetSelection(
  chosen: readonly Preset[],
  packageManager: PackageManager = "pnpm",
  extra: readonly OptionalFeatureId[] = [],
  omitted: readonly OptionalFeatureId[] = [],
): PresetFeatureSelection {
  if (chosen.length === 1 && extra.length === 0 && omitted.length === 0) {
    const only = chosen[0]!;
    if (only === "minimum" && packageManager === "pnpm") return minimumSelection;
  }
  const requested = combinedRequested(chosen, extra, omitted);
  const level = chosen.find(isStrictnessLevel);
  return {
    mode: "preset",
    ...(level === undefined ? {} : { preset: level }),
    presets: chosen,
    packageManager,
    requested,
    features: resolveFeatures(requested, packageManager),
    omitted: unique([...omitted]),
  };
}

function makePresetSelection(
  preset: StrictnessLevel,
  requested: readonly OptionalFeatureId[],
  packageManager: PackageManager = "pnpm",
): PresetFeatureSelection {
  return {
    mode: "preset",
    preset,
    presets: [preset],
    packageManager,
    requested,
    features: resolveFeatures(requested, packageManager),
    omitted: [],
  };
}

export function shippingGates(selection: FeatureSelection): readonly ShippingGate[] {
  const level =
    selection.mode === "preset" ? selection.preset : selection.presets?.find(isStrictnessLevel);
  return level === undefined ? [] : shippingGatesByPreset[level];
}

export function createFeatureSelection(
  requested: readonly OptionalFeatureId[],
  packageManager: PackageManager = "pnpm",
): CustomFeatureSelection {
  return {
    mode: "features",
    packageManager,
    requested: unique(requested),
    features: resolveFeatures(requested, packageManager),
    omitted: [],
  };
}

export function omitFeatures(
  selection: FeatureSelection,
  omitted: readonly OptionalFeatureId[],
): FeatureSelection {
  const omittedSet = unique([...selection.omitted, ...omitted]);
  const requested = selection.requested.filter((feature) => !omittedSet.includes(feature));
  return {
    ...selection,
    requested,
    features: resolveFeatures(requested, selection.packageManager).filter(
      (feature) => !omittedSet.includes(feature as OptionalFeatureId),
    ),
    omitted: omittedSet,
  };
}

/** Refuse a removal that dependency resolution would put back. */
export function refuseRequiredRemovals(selection: FeatureSelection): void {
  const blocked = selection.omitted.filter((id) => selection.features.includes(id));
  if (blocked.length === 0) return;
  let requiredBy: Readonly<Record<string, { readonly requiredBy: readonly string[] }>> = {};
  try {
    requiredBy = resolveCapabilities(capabilityGraph, selection.requested).dependencies;
  } catch {
    requiredBy = {};
  }
  const details = blocked.map((id) => {
    const needed = requiredBy[id]?.requiredBy ?? [];
    return needed.length > 0 ? `${id} (needed by ${needed.join(", ")})` : id;
  });
  throw new Error(`Cannot remove ${details.join("; ")}.`);
}

export function selectionWarnings(selection: FeatureSelection): readonly SelectionWarning[] {
  if (has(selection, "ultracite") && has(selection, "anti-slop-effect")) {
    return [
      {
        id: "ultracite-anti-slop-effect",
        message: "Ultracite does not support anti-slop-effect. It will not be applied.",
        omitted: ["anti-slop-effect"],
      },
    ];
  }

  return [];
}

export function resolveFeatures(
  requested: readonly OptionalFeatureId[],
  packageManager: PackageManager = "pnpm",
): readonly FeatureId[] {
  let resolution;
  try {
    resolution = resolveCapabilities(capabilityGraph, requested);
  } catch (error) {
    if (error instanceof CapabilityResolutionError) {
      if (error.message.startsWith("Unknown capability")) {
        const id = requested.find((candidate) => !capabilityGraph.byId.has(candidate));
        throw new Error(`Unknown feature: ${id ?? "unknown"}`);
      }
      if (error.message.includes('choiceGroup "react-compiler"')) {
        throw new CapabilityResolutionError(
          `${error.message} React Compiler integrations are mutually exclusive. Select only one backend.`,
        );
      }
    }
    throw error;
  }

  const corePackageManager = `typescript-node-${packageManager}` as CoreFeatureId;
  return [corePackageManager, "obvious-scripts", ...(resolution.resolved as OptionalFeatureId[])];
}

export function interactiveSelectionState(
  requested: readonly OptionalFeatureId[],
): Readonly<Record<OptionalFeatureId, CapabilitySelectionState>> {
  return deriveCapabilitySelection(capabilityGraph, requested) as Readonly<
    Record<OptionalFeatureId, CapabilitySelectionState>
  >;
}

function unique(features: readonly OptionalFeatureId[]): readonly OptionalFeatureId[] {
  return [...new Set(features)];
}

function has(selection: FeatureSelection, feature: OptionalFeatureId): boolean {
  return selection.features.includes(feature);
}
