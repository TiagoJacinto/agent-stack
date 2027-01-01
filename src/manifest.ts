import { createHash } from "node:crypto";
import { createRequire } from "node:module";

import {
  capabilityGraph,
  type FeatureId,
  type FeatureSelection,
  type PackageManager,
} from "./catalog.js";
import { resolveCapabilities } from "./capability-graph.js";
import type { RatingRecord } from "./ratings.js";

const require = createRequire(import.meta.url);
const packageVersion = (require("../package.json") as { version: string }).version;

export interface ResolutionSnapshot {
  readonly at: string;
  readonly operation: "create" | "merge";
  readonly requested: readonly string[];
  readonly resolved: readonly string[];
  readonly omitted: readonly string[];
  readonly dependencies: Readonly<Record<string, { readonly requiredBy: readonly string[] }>>;
}

export interface ManifestV2 {
  readonly schemaVersion: 2;
  readonly agentStackVersion?: string;
  readonly packageManager: PackageManager;
  readonly initialPreset?: string;
  readonly presets?: readonly string[];
  readonly selection: {
    readonly mode: "preset" | "features";
    readonly presets?: readonly string[];
    readonly requested: readonly string[];
    readonly resolved: readonly string[];
    readonly omitted: readonly string[];
    readonly dependencies: Readonly<Record<string, { readonly requiredBy: readonly string[] }>>;
  };
  readonly features: readonly string[];
  readonly managedFiles: Readonly<
    Record<string, { readonly capability: string; readonly sha256: string }>
  >;
  readonly resolutionHistory: readonly ResolutionSnapshot[];
  readonly ratings?: RatingRecord["ratings"];
  readonly suggestions?: RatingRecord["suggestions"];
}

export function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function resolutionSnapshot(
  selection: FeatureSelection,
  operation: "create" | "merge",
  at = new Date().toISOString(),
): ResolutionSnapshot {
  const optionalRequested = selection.requested;
  let graphResolution;
  try {
    graphResolution = resolveCapabilities(capabilityGraph, optionalRequested);
  } catch {
    // A conflicting merge is rejected later during reconciliation. Keep planning its files so
    // the conflict report names the actual managed artifacts instead of failing while rendering
    // an intermediate manifest snapshot.
    try {
      graphResolution = resolveCapabilities(capabilityGraph, selection.requested);
    } catch {
      graphResolution = { dependencies: {} };
    }
  }
  const resolved = selection.features;
  const dependencies = Object.fromEntries(
    Object.entries(graphResolution.dependencies).map(([id, reason]) => [id, reason]),
  );
  if (
    selection.requested.includes("ultracite") &&
    selection.features.includes("oxlint") &&
    !selection.requested.includes("oxlint") &&
    dependencies.oxlint === undefined
  ) {
    dependencies.oxlint = { requiredBy: ["ultracite"] };
  }
  return {
    at,
    operation,
    requested: optionalRequested,
    resolved,
    omitted: selection.omitted,
    dependencies,
  };
}

export function createManifest(
  selection: FeatureSelection,
  managedFiles: Readonly<
    Record<string, { readonly capability: string; readonly sha256: string }>
  > = {},
  rating?: RatingRecord,
  operation: "create" | "merge" = "create",
): ManifestV2 {
  const snapshot = resolutionSnapshot(selection, operation);
  const initialPreset = initialPresetOf(selection);
  const chosen = chosenPresets(selection);
  return {
    schemaVersion: 2,
    agentStackVersion: packageVersion,
    ...(initialPreset === undefined ? {} : { initialPreset }),
    ...(chosen.length === 0 ? {} : { presets: chosen }),
    packageManager: selection.packageManager,
    selection: {
      mode: selection.mode,
      ...(chosen.length === 0 ? {} : { presets: chosen }),
      requested: snapshot.requested,
      resolved: snapshot.resolved,
      omitted: snapshot.omitted,
      dependencies: snapshot.dependencies,
    },
    features: selection.features,
    managedFiles,
    resolutionHistory: [snapshot],
    ...(rating === undefined ? {} : rating),
  };
}

export function normalizeManifest(raw: Record<string, unknown>): ManifestV2 {
  const selection = isObject(raw.selection) ? raw.selection : {};
  const features = stringArray(raw.features);
  const resolved =
    stringArray(selection.resolved).length > 0 ? stringArray(selection.resolved) : features;
  const requested =
    stringArray(selection.requested).length > 0 ? stringArray(selection.requested) : resolved;
  const omitted = stringArray(selection.omitted);
  const packageManager: PackageManager = raw.packageManager === "bun" ? "bun" : "pnpm";
  const dependencies = isObject(selection.dependencies)
    ? Object.fromEntries(
        Object.entries(selection.dependencies).flatMap(([id, value]) =>
          isObject(value) ? [[id, { requiredBy: stringArray(value.requiredBy) }] as const] : [],
        ),
      )
    : Object.fromEntries(resolved.map((id) => [id, { requiredBy: [] }] as const));
  const history = Array.isArray(raw.resolutionHistory)
    ? raw.resolutionHistory.filter(isSnapshot).slice(-20)
    : [];
  return {
    schemaVersion: 2,
    ...(typeof raw.agentStackVersion === "string"
      ? { agentStackVersion: raw.agentStackVersion }
      : {}),
    ...(typeof raw.initialPreset === "string" ? { initialPreset: raw.initialPreset } : {}),
    ...(stringArray(raw.presets).length > 0
      ? { presets: stringArray(raw.presets) }
      : typeof raw.initialPreset === "string"
        ? { presets: [raw.initialPreset] }
        : {}),
    packageManager,
    selection: {
      mode:
        selection.mode === "preset" ||
        (typeof raw.initialPreset === "string" && !isObject(raw.selection))
          ? "preset"
          : "features",
      ...(stringArray(selection.presets).length > 0
        ? { presets: stringArray(selection.presets) }
        : stringArray(raw.presets).length > 0
          ? { presets: stringArray(raw.presets) }
          : typeof raw.initialPreset === "string"
            ? { presets: [raw.initialPreset] }
            : {}),
      requested,
      resolved,
      omitted,
      dependencies,
    },
    features,
    managedFiles: isObject(raw.managedFiles) ? normalizeManagedFiles(raw.managedFiles) : {},
    resolutionHistory: history,
    ...(isObject(raw.ratings) ? { ratings: raw.ratings as RatingRecord["ratings"] } : {}),
    ...(Array.isArray(raw.suggestions)
      ? { suggestions: raw.suggestions as RatingRecord["suggestions"] }
      : {}),
  };
}

export function appendResolutionHistory(
  existing: readonly ResolutionSnapshot[],
  next: ResolutionSnapshot,
): readonly ResolutionSnapshot[] {
  const previous = existing.at(-1);
  const same =
    previous !== undefined &&
    JSON.stringify(snapshotWithoutTime(previous)) === JSON.stringify(snapshotWithoutTime(next));
  return (same ? existing : [...existing, next]).slice(-20);
}

function snapshotWithoutTime(snapshot: ResolutionSnapshot): Omit<ResolutionSnapshot, "at"> {
  const { at: _at, ...rest } = snapshot;
  return rest;
}

function chosenPresets(selection: FeatureSelection): readonly string[] {
  if (selection.presets !== undefined && selection.presets.length > 0) return selection.presets;
  return selection.mode === "preset" && selection.preset !== undefined ? [selection.preset] : [];
}

function initialPresetOf(selection: FeatureSelection): string | undefined {
  if (selection.mode === "preset" && selection.preset !== undefined) return selection.preset;
  return chosenPresets(selection)[0];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function isSnapshot(value: unknown): value is ResolutionSnapshot {
  return isObject(value) && typeof value.at === "string" && typeof value.operation === "string";
}

function normalizeManagedFiles(value: Record<string, unknown>): ManifestV2["managedFiles"] {
  return Object.fromEntries(
    Object.entries(value).flatMap(([path, entry]) =>
      isObject(entry) && typeof entry.capability === "string" && typeof entry.sha256 === "string"
        ? [[path, { capability: entry.capability, sha256: entry.sha256 }] as const]
        : [],
    ),
  );
}

export function featureForPath(path: string, selection: FeatureSelection): string {
  if (selection.features.includes("control-plane-template")) {
    if (path === ".agent-stack/control-plane.config.json") return "control-plane-configuration";
    const route = [
      "overview",
      "health",
      "configuration",
      "operations",
      "diagnostics",
      "self-test",
    ].find((name) => path === `src/control-plane/routes/${name}.tsx`);
    if (route !== undefined) return `control-plane-${route}`;
    if (
      path.startsWith("src/control-plane/") ||
      path === "src/app.tsx" ||
      path === "src/App.tsx" ||
      path === "tools/control-plane-smoke.ts"
    ) {
      return "control-plane-template";
    }
  }
  const match = [...selection.features].find((feature) => path.includes(feature));
  return match ?? "core";
}

export type ManifestFeature = FeatureId;
