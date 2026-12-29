import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import {
  coreFeatures,
  featureCatalog,
  type FeatureId,
  type FeatureSelection,
  type PackageManager,
} from "./catalog.js";
import {
  addMutationStep,
  mergePackageJson,
  parseJsonObject,
  prepareNewFile,
  reconcileFile,
  type Reconciliation,
} from "./merge.js";
import {
  packageScriptCommand,
  projectChecks,
  projectFiles,
  projectScripts,
  toolSources,
} from "./project-template.js";
import { missingChecks } from "./scripts.js";

export interface GenerateProjectOptions {
  readonly targetDirectory: string;
  readonly selection: FeatureSelection;
}

export interface GeneratedProject {
  readonly directory: string;
  readonly files: readonly string[];
  /** What the user still has to do for every selected check to run. */
  readonly notices: readonly string[];
}

export class MergeConflictError extends Error {
  constructor(readonly conflicts: readonly string[]) {
    super(`Merge conflicts:\n${conflicts.join("\n")}`);
    this.name = "MergeConflictError";
  }
}

export async function ensureTargetDirectoryIsEmpty(targetDirectory: string): Promise<void> {
  await assertTargetIsEmpty(resolve(targetDirectory));
}

export async function generateProject(options: GenerateProjectOptions): Promise<GeneratedProject> {
  const directory = resolve(options.targetDirectory);
  await ensureTargetDirectoryIsEmpty(directory);

  const projectName = normalizePackageName(basename(directory));
  const files = projectFiles(projectName, options.selection, { examples: true });
  await writeFiles(directory, files);

  return { directory, files: Object.keys(files).sort(), notices: [] };
}

export async function mergeProject(options: GenerateProjectOptions): Promise<GeneratedProject> {
  const directory = resolve(options.targetDirectory);
  await ensureTargetDirectoryExists(directory);

  const projectName = normalizePackageName(basename(directory));
  const { selection } = options;
  const installed = await readInstalled(directory);
  const packageManager = installed?.packageManager ?? selection.packageManager;
  const earlier = { ...selection, packageManager, features: installed?.features ?? [] };
  const present = await readPackageEntries(directory);
  const removed = removedFeatures(present, earlier).filter(
    (feature) => !selection.features.includes(feature),
  );
  const recorded: FeatureSelection = {
    ...earlier,
    features: [...new Set([...earlier.features, ...selection.features])],
  };
  const whole: FeatureSelection = {
    ...recorded,
    // A project that left Vitest still has its `tests` folder, which the linters check.
    features: recorded.features.filter(
      (feature) => feature === "vitest" || !removed.includes(feature),
    ),
  };
  const entries = await readdir(directory);
  const tests = { tests: entries.includes("tests") };
  const scripts = mergedScripts(
    { present: present.scripts, earlier, selection, recorded },
    projectScripts(whole, tests),
  );
  const files = projectFiles(projectName, selection, { examples: false, whole, scripts });
  // A workflow from an earlier command gains the new step, and nothing else.
  const command = packageScriptCommand(packageManager, "mutation");
  const addsMutationStep =
    selection.features.includes("mutation-testing") &&
    !selection.features.includes("github-actions") &&
    installed?.features.includes("github-actions") === true;
  const changes = await planMerge(directory, {
    ...reconcileFiles(files),
    "package.json": reconcilePackageJson(files["package.json"] ?? "", { earlier, whole }),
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
      projectChecks(whole, tests).filter(
        ({ tool, script }) =>
          Object.hasOwn(scripts, script) &&
          (tool === "tsc" || !removed.includes(toolSources[tool].feature)),
      ),
      (script) => packageScriptCommand(packageManager, script),
    ),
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

/** The selection that earlier commands recorded in the project's manifest, if there is one. */
interface Installed {
  readonly features: readonly FeatureId[];
  readonly packageManager: PackageManager;
}

async function readInstalled(directory: string): Promise<Installed | undefined> {
  const path = resolve(directory, manifestPath);
  await assertSafeDestination(directory, manifestPath, path);
  const content = await readExistingFile(path);
  if (content === undefined) return undefined;
  const manifest = parseJsonObject(manifestPath, content);
  const features = Array.isArray(manifest.features) ? manifest.features : [];
  return {
    features: features.filter(isFeatureId),
    packageManager: manifest.packageManager === "bun" ? "bun" : "pnpm",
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
): Readonly<Record<string, Reconcile>> {
  return Object.fromEntries(
    Object.entries(files).map(([path, generated]): [string, Reconcile] => [
      path,
      (existing) =>
        existing === undefined
          ? { content: prepareNewFile(path, generated), changed: true, conflicts: [] }
          : reconcileFile(path, existing, generated),
    ]),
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
    if (isMissingDirectory(error)) {
      await mkdir(directory, { recursive: true });
      return;
    }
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
