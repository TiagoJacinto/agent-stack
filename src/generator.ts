import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import {
  coreFeatures,
  featureCatalog,
  type FeatureId,
  type OptionalFeatureId,
  isPresetName,
  isStrictnessLevel,
  strictnessLevels,
  type FeatureSelection,
  type PackageManager,
  type Preset,
} from "./catalog.js";
import {
  addMutationStep,
  mergePackageJson,
  parseJsonObject,
  prepareNewFile,
  reconcileFile,
  replaceSection,
  type Reconciliation,
} from "./merge.js";
import {
  controlPlaneExampleTest,
  packageScriptCommand,
  projectChecks,
  projectFiles,
  projectScripts,
  toolSources,
} from "./project-template.js";
import {
  agentInstructionsSection,
  mergeRatingRecords,
  readmeRatingsSection,
  readRatingRecord,
  type RatingRecord,
} from "./ratings.js";
import { missingChecks } from "./scripts.js";
import { featureForPath, normalizeManifest, sha256, type ManifestV2 } from "./manifest.js";

export interface GenerateProjectOptions {
  readonly targetDirectory: string;
  readonly selection: FeatureSelection;
  /**
   * When true, the package manager came from `--package-manager` or an on-screen
   * change, so merge does not detect one from the project.
   */
  readonly packageManagerExplicit?: boolean;
}

export interface GeneratedProject {
  readonly directory: string;
  readonly files: readonly string[];
  /** What the user still has to do for every selected check to run. */
  readonly notices: readonly string[];
  /** What the project's manifest records about ratings, including those from earlier merges. */
  readonly rating?: RatingRecord | undefined;
  /** The package manager the project uses after this run. */
  readonly packageManager: PackageManager;
}

export class MergeConflictError extends Error {
  constructor(readonly conflicts: readonly string[]) {
    super(`Merge conflicts:\n${conflicts.join("\n")}`);
    this.name = "MergeConflictError";
  }
}

/** Writes nothing: a missing directory counts as empty. */
export async function ensureTargetDirectoryIsEmpty(targetDirectory: string): Promise<void> {
  await assertTargetIsEmpty(resolve(targetDirectory));
}

export async function generateProject(options: GenerateProjectOptions): Promise<GeneratedProject> {
  const directory = resolve(options.targetDirectory);
  await ensureTargetDirectoryIsEmpty(directory);

  const projectName = normalizePackageName(basename(directory));
  const files = projectFiles(projectName, options.selection, { examples: true });
  await mkdir(directory, { recursive: true });
  await writeFiles(directory, files);

  const rating = options.selection.rating;
  return {
    directory,
    files: Object.keys(files).sort(),
    notices: [],
    rating,
    packageManager: options.selection.packageManager,
  };
}

export async function mergeProject(options: GenerateProjectOptions): Promise<GeneratedProject> {
  const directory = resolve(options.targetDirectory);
  await ensureTargetDirectoryExists(directory);

  const projectName = normalizePackageName(basename(directory));
  const installed = await readInstalled(directory);
  const inspection = await inspectMergePackageManager(directory);
  const detected = inspection.status === "detected" ? inspection : undefined;
  if (
    options.packageManagerExplicit === true &&
    detected !== undefined &&
    detected.packageManager !== options.selection.packageManager
  ) {
    throw new Error(
      `This project uses ${detected.packageManager} (from ${detected.source}). Merge does not switch the package manager to ${options.selection.packageManager}.`,
    );
  }
  if (options.packageManagerExplicit !== true && inspection.status === "ambiguous") {
    throw new Error(ambiguousPackageManagerMessage(inspection.sources));
  }
  const packageManager =
    options.packageManagerExplicit === true
      ? options.selection.packageManager
      : (detected?.packageManager ?? options.selection.packageManager);
  const selection = reselectPackageManager(options.selection, packageManager);
  const earlierRequested =
    installed?.manifest.selection.requested.filter((feature) =>
      featureCatalog.some(({ id }) => id === feature),
    ) ?? [];
  const typedEarlierRequested = earlierRequested as OptionalFeatureId[];
  const earlier = {
    ...selection,
    packageManager,
    requested: typedEarlierRequested,
    features: installed?.features ?? [],
  };
  const present = await readPackageEntries(directory);
  const removed = [
    ...removedFeatures(present, earlier),
    ...(earlier.features.includes("property-testing") &&
    !present.dependencies.includes("@fast-check/vitest")
      ? ["property-testing" as FeatureId]
      : []),
    ...(earlier.features.includes("state-machine-testing") &&
    !present.dependencies.includes("fast-check")
      ? ["state-machine-testing" as FeatureId]
      : []),
  ].filter(
    (feature, index, all) =>
      !selection.features.includes(feature) && all.indexOf(feature) === index,
  );
  const recorded: FeatureSelection = {
    ...earlier,
    requested: [...new Set([...earlier.requested, ...selection.requested])] as OptionalFeatureId[],
    features: [...new Set([...earlier.features, ...selection.features])],
  };
  const keptFeatures = recorded.features.filter((feature) => {
    if (removed.includes(feature)) return false;
    const node = featureCatalog.find(({ id }) => id === feature);
    return !node?.dependencies.some((dependency) => removed.includes(dependency));
  });
  const previousPresets =
    installed?.manifest.presets ?? installed?.manifest.selection.presets ?? [];
  const combined = [...new Set([...previousPresets, ...(selection.presets ?? [])])].filter(
    (name): name is Preset => isPresetName(name),
  );
  // Merge adds capabilities. A weaker incoming preset cannot lower the release floor.
  const level = strictnessLevels.findLast((name) => combined.includes(name));
  const keptPresets = combined.filter((name) => !isStrictnessLevel(name) || name === level);
  const keptOmitted = [
    ...new Set([...(installed?.manifest.selection.omitted ?? []), ...selection.omitted]),
  ].filter(
    (id): id is OptionalFeatureId =>
      featureCatalog.some((feature) => feature.id === id) &&
      !keptFeatures.some((feature) => feature === id),
  );
  const whole: FeatureSelection = {
    ...(level === undefined ? recorded : { ...recorded, mode: "preset" as const, preset: level }),
    presets: keptPresets,
    features: keptFeatures,
    omitted: keptOmitted,
  };
  // A project that left Vitest still has its `tests` folder, which the linters
  // continue to check even after the Vitest dependency is removed.
  const checkWhole: FeatureSelection = {
    ...whole,
    features:
      removed.includes("vitest") && recorded.features.includes("vitest")
        ? [...whole.features, "vitest"]
        : whole.features,
  };
  const rating = mergeRatingRecords(installed?.rating, selection.rating, recorded.features);
  const entries = await readdir(directory);
  const tests = { tests: entries.includes("tests") };
  const scripts = mergedScripts(
    { present: present.scripts, earlier, selection, recorded },
    projectScripts(checkWhole, tests),
  );
  const generatedFiles = {
    ...projectFiles(projectName, selection, {
      examples: false,
      whole,
      scripts,
      rating,
      operation: "merge",
    }),
    ...(whole.features.includes("control-plane-template") && whole.features.includes("vitest")
      ? { "tests/index.test.ts": controlPlaneExampleTest() }
      : {}),
  };
  const files = refreshManagedFiles(await remapLegacyReactPaths(directory, generatedFiles), whole);
  const preservedControlPlanePaths = await userOwnedControlPlanePaths(
    directory,
    files,
    installed?.manifest,
  );
  const mergeFiles = withoutManagedFileHashes(files, preservedControlPlanePaths);
  const hasNewFeature = selection.features.some(
    (feature) =>
      !earlier.features.includes(feature) ||
      removed.includes(feature) ||
      removedFeatures(present, earlier).includes(feature),
  );
  const stableFiles =
    hasNewFeature ||
    keptPresets.some((name) => !previousPresets.includes(name)) ||
    selection.rating !== undefined ||
    installed?.schemaVersion !== 2
      ? mergeFiles
      : Object.fromEntries(
          Object.entries(mergeFiles).filter(
            ([path]) =>
              path !== ".agent-stack/commands.json" &&
              path !== manifestPath &&
              path !== "package.json" &&
              path !== "README.md",
          ),
        );
  // A workflow from an earlier command gains the new step, and nothing else.
  const command = packageScriptCommand(packageManager, "mutation");
  const addsMutationStep =
    selection.features.includes("mutation-testing") &&
    !selection.features.includes("github-actions") &&
    installed?.features.includes("github-actions") === true;
  const sections: readonly SectionChange[] = [
    {
      path: "README.md",
      previous: readmeRatingsSection(installed?.rating),
      next: readmeRatingsSection(rating),
    },
    {
      path: "AGENTS.md",
      previous: agentInstructionsSection(installed?.rating),
      next: agentInstructionsSection(rating),
    },
  ];
  const reconciles = {
    ...reconcileFiles(stableFiles, { keepLineEndings: rating !== undefined }, installed?.manifest),
    ...userOwnedReactReconciles(stableFiles, whole),
    ...managedControlPlaneReconciles(stableFiles, installed?.manifest),
  };
  const changes = await planMerge(directory, {
    ...reconciles,
    ...reconcileSections(sections, reconciles),
    ...(stableFiles["package.json"] === undefined
      ? {}
      : {
          "package.json": reconcilePackageJson(mergeFiles["package.json"] ?? "", {
            earlier,
            whole,
          }),
        }),
    ...(addsMutationStep
      ? { [ciWorkflow]: (existing: string | undefined) => addMutationStep(existing, command) }
      : {}),
  });

  const conflicts = [
    ...changes.conflicts,
    ...(selection.features.includes("mutation-testing") ? hidingStrykerConfigs(entries) : []),
  ];
  if (conflicts.length > 0) throw new MergeConflictError(conflicts);

  await writeFiles(directory, changes.files);
  const merged = await readPackageEntries(directory);
  return {
    directory,
    files: Object.keys(changes.files).sort(),
    notices: missingChecks(
      merged.scripts,
      projectChecks(checkWhole, tests).filter(
        ({ tool, script }) =>
          Object.hasOwn(scripts, script) &&
          (tool === "tsc" || !removed.includes(toolSources[tool].feature)),
      ),
      (script) => packageScriptCommand(packageManager, script),
    ),
    rating,
    packageManager,
  };
}

async function writeFiles(
  directory: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const destination = resolve(directory, relativePath);
    await assertSafeDestination(directory, relativePath, destination);
    await mkdir(dirname(destination), { recursive: true });
    await assertSafeDestination(directory, relativePath, destination);
    await writeFile(destination, content, "utf8");
  }
}

const manifestPath = ".agent-stack/manifest.json";
const ciWorkflow = ".github/workflows/ci.yml";

function isManagedControlPlanePath(path: string): boolean {
  return (
    path === "src/app.tsx" ||
    path === "src/App.tsx" ||
    path.startsWith("src/control-plane/") ||
    path === "src/control-plane/ControlPlaneApp.tsx" ||
    path === "tools/control-plane-smoke.ts" ||
    path === ".agent-stack/control-plane.config.json"
  );
}

function isControlPlaneCapability(capability: string): boolean {
  return capability === "control-plane-template" || capability.startsWith("control-plane-");
}

/** Existing React entry points belong to the project once they exist. */
function userOwnedReactReconciles(
  files: Readonly<Record<string, string>>,
  selection: FeatureSelection,
): Readonly<Record<string, Reconcile>> {
  if (!selection.features.includes("control-plane-template")) return {};
  return Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path.endsWith(".tsx") && !isManagedControlPlanePath(path))
      .map(([path, generated]) => [
        path,
        (existing: string | undefined): Reconciliation =>
          existing === undefined
            ? { content: prepareNewFile(path, generated), changed: true, conflicts: [] }
            : { content: existing, changed: false, conflicts: [] },
      ]),
  );
}

/** Paths that already exist but were not generated by the control-plane capability stay yours. */
async function userOwnedControlPlanePaths(
  directory: string,
  files: Readonly<Record<string, string>>,
  manifest: ManifestV2 | undefined,
): Promise<readonly string[]> {
  const candidates = Object.keys(files).filter(isManagedControlPlanePath);
  return (
    await Promise.all(
      candidates.map(async (path) => {
        const destination = resolve(directory, path);
        await assertSafeDestination(directory, path, destination);
        const existing = await readExistingFile(destination);
        const recorded = manifest?.managedFiles[path];
        const unchanged = recorded !== undefined && sha256(existing ?? "") === recorded.sha256;
        return existing !== undefined &&
          (recorded === undefined || (!unchanged && !isControlPlaneCapability(recorded.capability)))
          ? path
          : undefined;
      }),
    )
  ).filter((path): path is string => path !== undefined);
}

/** Do not claim an existing user-owned control-plane path in the generated manifest. */
function withoutManagedFileHashes(
  files: Readonly<Record<string, string>>,
  paths: readonly string[],
): Readonly<Record<string, string>> {
  if (paths.length === 0 || files[manifestPath] === undefined) return files;
  const generated = JSON.parse(files[manifestPath]!) as {
    managedFiles?: Record<string, unknown>;
  };
  if (generated.managedFiles === undefined) return files;
  const managedFiles = { ...generated.managedFiles };
  paths.forEach((path) => delete managedFiles[path]);
  return {
    ...files,
    [manifestPath]: `${JSON.stringify({ ...generated, managedFiles }, null, 2)}\n`,
  };
}

function managedControlPlaneReconciles(
  files: Readonly<Record<string, string>>,
  manifest: ManifestV2 | undefined,
): Readonly<Record<string, Reconcile>> {
  return Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => isManagedControlPlanePath(path))
      .map(([path, generated]) => [
        path,
        (existing: string | undefined): Reconciliation => {
          if (existing === undefined) {
            return { content: prepareNewFile(path, generated), changed: true, conflicts: [] };
          }
          const recorded = manifest?.managedFiles[path];
          if (recorded === undefined) {
            return {
              content: existing,
              changed: false,
              conflicts: [],
            };
          }
          if (sha256(existing) !== recorded.sha256) {
            if (!isControlPlaneCapability(recorded.capability)) {
              return { content: existing, changed: false, conflicts: [] };
            }
            return {
              content: existing,
              changed: false,
              conflicts: [`${path}: managed control-plane file changed since last generation`],
            };
          }
          return { content: prepareNewFile(path, generated), changed: true, conflicts: [] };
        },
      ]),
  );
}

/** The files Stryker uses before it looks for `stryker.config.mjs`, found by running it. */
const earlierStrykerConfigs = [
  "stryker.conf.json",
  "stryker.conf.js",
  "stryker.conf.mjs",
  "stryker.conf.cjs",
  "stryker.config.json",
  "stryker.config.js",
];

function hidingStrykerConfigs(entries: readonly string[]): readonly string[] {
  return earlierStrykerConfigs
    .filter((name) => entries.includes(name))
    .map(
      (name) =>
        `${name}: Stryker reads it instead of stryker.config.mjs. Move its settings to stryker.config.mjs and delete it`,
    );
}

/** What earlier commands recorded in the project's manifest, if there is one. */
interface Installed {
  readonly features: readonly FeatureId[];
  readonly packageManager: PackageManager;
  readonly rating: RatingRecord | undefined;
  readonly manifest: ManifestV2;
  readonly schemaVersion: number;
}

async function readInstalled(directory: string): Promise<Installed | undefined> {
  const path = resolve(directory, manifestPath);
  await assertSafeDestination(directory, manifestPath, path);
  const content = await readExistingFile(path);
  if (content === undefined) return undefined;
  const rawManifest = parseJsonObject(manifestPath, content);
  const manifest = normalizeManifest(rawManifest);
  const features = manifest.features;
  return {
    features: features.filter(isFeatureId),
    packageManager: manifest.packageManager === "bun" ? "bun" : "pnpm",
    rating: readRatingRecord(rawManifest),
    manifest,
    schemaVersion: typeof rawManifest.schemaVersion === "number" ? rawManifest.schemaVersion : 1,
  };
}

export interface DetectedMergePackageManager {
  readonly packageManager: PackageManager;
  readonly source: string;
}

export type MergePackageManagerInspection =
  | ({ readonly status: "detected" } & DetectedMergePackageManager)
  | { readonly status: "ambiguous"; readonly sources: readonly string[] }
  | { readonly status: "none" }
  | { readonly status: "unreadable" };

/**
 * Manifest, then package.json, then lockfiles. Unreadable or invalid paths
 * stay unreadable so the screen does not claim pnpm. Both lockfiles
 * together are ambiguous unless a stronger hint already decided.
 */
export async function inspectMergePackageManager(
  directory: string,
): Promise<MergePackageManagerInspection> {
  try {
    const resolved = resolve(directory);
    const installed = await readInstalled(resolved);
    if (installed !== undefined) {
      return {
        status: "detected",
        packageManager: installed.packageManager,
        source: ".agent-stack/manifest.json",
      };
    }
    const fromPackageJson = await readPackageJsonPackageManager(resolved);
    if (fromPackageJson !== undefined) {
      return { status: "detected", packageManager: fromPackageJson, source: "package.json" };
    }
    return await readLockfilePackageManager(resolved);
  } catch {
    return { status: "unreadable" };
  }
}

export function ambiguousPackageManagerMessage(sources: readonly string[]): string {
  return (
    `Both ${sources.join(" and ")} are present, so the package manager is ambiguous. ` +
    `Pass --package-manager pnpm or --package-manager bun.`
  );
}

export function mergePackageManagerLabel(inspection: MergePackageManagerInspection): string {
  if (inspection.status === "detected") return `auto (${inspection.packageManager})`;
  if (inspection.status === "ambiguous") return "choose pnpm or bun";
  if (inspection.status === "unreadable") return "auto";
  return "auto (pnpm)";
}

async function readPackageJsonPackageManager(
  directory: string,
): Promise<PackageManager | undefined> {
  const path = resolve(directory, "package.json");
  const content = await readExistingFile(path);
  if (content === undefined) return undefined;
  const value = parseJsonObject("package.json", content).packageManager;
  if (typeof value !== "string") return undefined;
  if (value === "bun" || value.startsWith("bun@")) return "bun";
  if (value === "pnpm" || value.startsWith("pnpm@")) return "pnpm";
  return undefined;
}

async function readLockfilePackageManager(
  directory: string,
): Promise<MergePackageManagerInspection> {
  const bunLock = (await fileExists(directory, "bun.lock"))
    ? "bun.lock"
    : (await fileExists(directory, "bun.lockb"))
      ? "bun.lockb"
      : undefined;
  const pnpmLock = (await fileExists(directory, "pnpm-lock.yaml")) ? "pnpm-lock.yaml" : undefined;
  if (bunLock !== undefined && pnpmLock !== undefined) {
    return { status: "ambiguous", sources: [bunLock, pnpmLock] };
  }
  if (bunLock !== undefined) {
    return { status: "detected", packageManager: "bun", source: bunLock };
  }
  if (pnpmLock !== undefined) {
    return { status: "detected", packageManager: "pnpm", source: pnpmLock };
  }
  return { status: "none" };
}

async function fileExists(directory: string, name: string): Promise<boolean> {
  try {
    await lstat(resolve(directory, name));
    return true;
  } catch (error) {
    if (isMissingDirectory(error)) return false;
    throw error;
  }
}

function reselectPackageManager(
  selection: FeatureSelection,
  packageManager: PackageManager,
): FeatureSelection {
  if (selection.packageManager === packageManager) return selection;
  const core = `typescript-node-${packageManager}` as const;
  return {
    ...selection,
    packageManager,
    features: selection.features.map((feature) =>
      feature === "typescript-node-pnpm" || feature === "typescript-node-bun" ? core : feature,
    ),
  };
}

function isFeatureId(value: unknown): value is FeatureId {
  const core: readonly unknown[] = [...coreFeatures, "typescript-node-bun"];
  return core.includes(value) || featureCatalog.some(({ id }) => id === value);
}

type Scripts = Readonly<Record<string, string>>;

/** Whether a script is exactly what the CLI generates, with a `tests` folder or without one. */
function isGenerated(selection: FeatureSelection, name: string, script: unknown): boolean {
  return [true, false].some((tests) => projectScripts(selection, { tests })[name] === script);
}

/** Whether `check` is still the one that earlier commands generated, and calls the script. */
function generatedCheckCalls(scripts: Scripts, earlier: FeatureSelection, script: string): boolean {
  const { check } = scripts;
  return (
    check !== undefined &&
    isGenerated(earlier, "check", check) &&
    check.split(" && ").includes(packageScriptCommand(earlier.packageManager, script))
  );
}

/**
 * The scripts to merge. One that is gone from the project comes back only when this command selects
 * its feature or the generated `check` calls it.
 */
function mergedScripts(
  {
    present,
    earlier,
    selection,
    recorded,
  }: {
    readonly present: Scripts;
    readonly earlier: FeatureSelection;
    readonly selection: FeatureSelection;
    /** Everything recorded or selected, also when the user has removed it. */
    readonly recorded: FeatureSelection;
  },
  generated: Scripts,
): Scripts {
  const selected = projectScripts(selection);
  const scripts = Object.fromEntries(
    Object.entries(generated).filter(
      ([name]) =>
        Object.hasOwn(present, name) ||
        Object.hasOwn(selected, name) ||
        generatedCheckCalls(present, earlier, name),
    ),
  );
  // `check` also calls a script that the user now runs another tool with.
  const callable = Object.keys({ ...present, ...scripts }).map((name) =>
    packageScriptCommand(recorded.packageManager, name),
  );
  const check = (projectScripts(recorded)["check"] ?? "")
    .split(" && ")
    .filter((command) => callable.includes(command))
    .join(" && ");
  return { ...scripts, check };
}

/**
 * The recorded features whose tool the user has removed from `package.json`: the dependency is
 * gone, and the script is no longer the generated one. A script that is gone while the generated
 * `check` still calls it does not count, since it is added again.
 */
function removedFeatures(
  { scripts, dependencies }: PackageEntries,
  earlier: FeatureSelection,
): readonly FeatureId[] {
  return projectChecks(earlier).flatMap(({ tool, script }) => {
    if (tool === "tsc") return [];
    const { feature, dependency } = toolSources[tool];
    const kept =
      dependencies.includes(dependency) ||
      (Object.hasOwn(scripts, script)
        ? isGenerated(earlier, script, scripts[script])
        : generatedCheckCalls(scripts, earlier, script));
    return kept ? [] : [feature];
  });
}

/** A script that is exactly what earlier commands generated is replaced; any other is kept. */
function reconcilePackageJson(
  generated: string,
  { earlier, whole }: { readonly earlier: FeatureSelection; readonly whole: FeatureSelection },
): Reconcile {
  return (existing) =>
    existing === undefined
      ? { content: prepareNewFile("package.json", generated), changed: true, conflicts: [] }
      : mergePackageJson(
          existing,
          generated,
          (name, script) =>
            earlier.features.length > 0 &&
            isGenerated(earlier, name, script) &&
            !isGenerated(whole, name, script),
        );
}

interface PackageEntries {
  readonly scripts: Scripts;
  /** The names of the dependencies and development dependencies. */
  readonly dependencies: readonly string[];
}

async function readPackageEntries(directory: string): Promise<PackageEntries> {
  const path = resolve(directory, "package.json");
  await assertSafeDestination(directory, "package.json", path);
  const contents = parseJsonObject("package.json", (await readExistingFile(path)) ?? "{}");
  return {
    scripts: stringEntries(contents.scripts),
    dependencies: [contents.dependencies, contents.devDependencies].flatMap((entries) =>
      Object.keys(stringEntries(entries)),
    ),
  };
}

function stringEntries(value: unknown): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(value ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** Turns the text a file has now, if there is one, into the text it should have. */
type Reconcile = (existingContent: string | undefined) => Reconciliation;

function reconcileFiles(
  files: Readonly<Record<string, string>>,
  options: Parameters<typeof reconcileFile>[3],
  manifest?: ManifestV2,
): Readonly<Record<string, Reconcile>> {
  return Object.fromEntries(
    Object.entries(files).map(([path, generated]): [string, Reconcile] => [
      path,
      (existing) => {
        if (existing === undefined) {
          return { content: prepareNewFile(path, generated), changed: true, conflicts: [] };
        }
        const recorded = manifest?.managedFiles[path];
        if (recorded !== undefined && sha256(existing) === recorded.sha256) {
          const merged = reconcileFile(path, existing, generated, options);
          if (merged.conflicts.length === 0) return merged;
          return {
            content: prepareNewFile(path, generated),
            changed: existing !== generated,
            conflicts: [],
          };
        }
        return reconcileFile(path, existing, generated, options);
      },
    ]),
  );
}

/** Keep 3.0.0 PascalCase React filenames so merge does not write a second copy. */
async function remapLegacyReactPaths(
  directory: string,
  files: Readonly<Record<string, string>>,
): Promise<Readonly<Record<string, string>>> {
  const legacyApp = await fileExists(directory, "src/App.tsx");
  const currentApp = await fileExists(directory, "src/app.tsx");
  const legacyControlPlane = await fileExists(directory, "src/control-plane/ControlPlaneApp.tsx");
  const keepApp = legacyApp && !currentApp;
  const keepControlPlane = legacyControlPlane;
  if (!keepApp && !keepControlPlane) return files;
  return Object.fromEntries(
    Object.entries(files).map(([path, content]) => {
      let nextPath = path;
      let nextContent = content;
      if (keepApp && path === "src/app.tsx") nextPath = "src/App.tsx";
      if (keepControlPlane && path === "src/control-plane/control-plane-app.tsx") {
        nextPath = "src/control-plane/ControlPlaneApp.tsx";
      }
      if (keepApp) {
        nextContent = nextContent
          .replaceAll('from "./app"', 'from "./App"')
          .replaceAll('from "../src/app"', 'from "../src/App"');
      }
      if (keepControlPlane) {
        nextContent = nextContent.replaceAll(
          "./control-plane/control-plane-app",
          "./control-plane/ControlPlaneApp",
        );
      }
      return [nextPath, nextContent];
    }),
  );
}

function refreshManagedFiles(
  files: Readonly<Record<string, string>>,
  selection: FeatureSelection,
): Readonly<Record<string, string>> {
  const manifestContent = files[manifestPath];
  if (manifestContent === undefined) return files;
  const manifest = normalizeManifest(parseJsonObject(manifestPath, manifestContent));
  const managedFiles = Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path !== manifestPath)
      .map(([path, content]) => [
        path,
        { capability: featureForPath(path, selection), sha256: sha256(content) },
      ]),
  );
  return {
    ...files,
    [manifestPath]: `${JSON.stringify({ ...manifest, managedFiles }, null, 2)}\n`,
  };
}

/** A section that rating records put in a file, as it was and as it should be. */
interface SectionChange {
  readonly path: string;
  readonly previous: string;
  readonly next: string;
}

/**
 * Changes the sections an earlier command wrote. A file this command generates is then reconciled
 * as usual, and gets the new section with the rest of its block. Any other file only has its
 * section changed, and is not created.
 */
function reconcileSections(
  sections: readonly SectionChange[],
  reconciles: Readonly<Record<string, Reconcile>>,
): Readonly<Record<string, Reconcile>> {
  return Object.fromEntries(
    sections
      .filter(({ previous, next }) => previous !== "" && previous !== next)
      .map(({ path, previous, next }): [string, Reconcile] => {
        const reconcile = reconciles[path];
        return [
          path,
          (existing) => {
            if (existing === undefined) {
              return reconcile?.(existing) ?? { content: "", changed: false, conflicts: [] };
            }
            const content = replaceSection(existing, previous, reconcile === undefined ? next : "");
            return {
              ...(reconcile?.(content) ?? { content, conflicts: [] }),
              changed: true,
            };
          },
        ];
      }),
  );
}

async function planMerge(
  directory: string,
  reconciles: Readonly<Record<string, Reconcile>>,
): Promise<{ readonly files: Record<string, string>; readonly conflicts: readonly string[] }> {
  const planned: Record<string, string> = {};
  const conflicts: string[] = [];

  for (const [relativePath, reconcile] of Object.entries(reconciles)) {
    const destination = resolve(directory, relativePath);
    await assertSafeDestination(directory, relativePath, destination);
    const existingContent = await readExistingFile(destination);
    const reconciliation = reconcile(existingContent);
    conflicts.push(...reconciliation.conflicts);
    if (
      reconciliation.changed &&
      reconciliation.conflicts.length === 0 &&
      reconciliation.content !== existingContent
    ) {
      planned[relativePath] = reconciliation.content;
    }
  }

  return { files: planned, conflicts };
}

async function readExistingFile(destination: string): Promise<string | undefined> {
  try {
    return await readFile(destination, "utf8");
  } catch (error) {
    if (isMissingDirectory(error)) return undefined;
    throw error;
  }
}

async function assertSafeDestination(
  directory: string,
  relativePath: string,
  destination: string,
): Promise<void> {
  if (!destination.startsWith(`${directory}/`)) {
    throw new Error(`Template path escapes the project directory: ${relativePath}`);
  }

  const root = await lstat(directory);
  if (root.isSymbolicLink()) {
    throw new Error(`Template path uses a symlinked project directory: ${directory}`);
  }
  if ((await realpath(directory)) !== directory) {
    throw new Error(`Template path uses a symlinked ancestor: ${relativePath}`);
  }

  let current = directory;
  for (const segment of relative(directory, destination).split(sep)) {
    current = join(current, segment);
    try {
      const entry = await lstat(current);
      if (entry.isSymbolicLink()) {
        throw new Error(`Template path uses a symlink: ${relativePath}`);
      }
    } catch (error) {
      if (isMissingDirectory(error)) break;
      throw error;
    }
  }
}

async function ensureTargetDirectoryExists(directory: string): Promise<void> {
  try {
    const target = await stat(directory);
    if (!target.isDirectory()) {
      throw new Error(`Target is not a directory:\n${directory}`);
    }
  } catch (error) {
    if (isMissingDirectory(error)) {
      throw new Error(`Target directory does not exist:\n${directory}`);
    }
    throw error;
  }
}

async function assertTargetIsEmpty(directory: string): Promise<void> {
  try {
    const entries = await readdir(directory);
    if (entries.length > 0) {
      throw new Error(`Target directory is not empty:\n${directory}`);
    }
  } catch (error) {
    if (isMissingDirectory(error)) return;
    throw error;
  }
}

function isMissingDirectory(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function normalizePackageName(directoryName: string): string {
  const normalized = directoryName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (normalized.length === 0) {
    throw new Error(`Cannot derive a package name from directory: ${directoryName}`);
  }

  return normalized;
}
