import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import type { FeatureSelection } from "./catalog.js";
import { prepareNewFile, reconcileFile } from "./merge.js";
import { projectFiles, projectReadme } from "./project-template.js";
import { instructionsIn, type InstructionId, type RatingRecord } from "./ratings.js";

export interface GenerateProjectOptions {
  readonly targetDirectory: string;
  readonly selection: FeatureSelection;
}

export interface GeneratedProject {
  readonly directory: string;
  readonly files: readonly string[];
  /** What the project's manifest records about ratings, including those from earlier merges. */
  readonly rating?: RatingRecord | undefined;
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
  const files = projectFiles(projectName, options.selection);
  await mkdir(directory, { recursive: true });
  await writeFiles(directory, files);

  const rating = options.selection.mode === "features" ? options.selection.rating : undefined;
  return { directory, files: Object.keys(files).sort(), rating };
}

export async function mergeProject(options: GenerateProjectOptions): Promise<GeneratedProject> {
  const directory = resolve(options.targetDirectory);
  await ensureTargetDirectoryExists(directory);

  const projectName = normalizePackageName(basename(directory));
  const generatedFiles = projectFiles(projectName, options.selection);
  const files = Object.fromEntries(
    Object.entries(generatedFiles).filter(
      ([relativePath]) => !mergeOnlyExclusions.has(relativePath),
    ),
  );
  const instructions = await mergedInstructions(directory, generatedFiles);
  const rating = await mergedRating(directory, generatedFiles, instructions);
  if (rating !== undefined) {
    files["README.md"] = projectReadme(projectName, options.selection, rating);
  }
  const changes = await planMerge(directory, files, instructions);

  if (changes.conflicts.length > 0) {
    throw new MergeConflictError(changes.conflicts);
  }

  await writeFiles(directory, changes.files);
  return { directory, files: Object.keys(changes.files).sort(), rating };
}

async function readProjectFile(directory: string, path: string): Promise<string | undefined> {
  const destination = resolve(directory, path);
  await assertSafeDestination(directory, path, destination);
  return readExistingFile(destination);
}

/** The rating instructions AGENTS.md will hold, including any an earlier run left there. */
async function mergedInstructions(
  directory: string,
  generatedFiles: Readonly<Record<string, string>>,
): Promise<readonly InstructionId[]> {
  const path = "AGENTS.md";
  const generated = generatedFiles[path];
  const existing = await readProjectFile(directory, path);
  if (existing === undefined) return instructionsIn(generated ?? "");
  return instructionsIn(
    generated === undefined ? existing : reconcileFile(path, existing, generated).content,
  );
}

/** The ratings the merged manifest will hold, so that the README can list all of them. */
async function mergedRating(
  directory: string,
  generatedFiles: Readonly<Record<string, string>>,
  instructions: readonly InstructionId[],
): Promise<RatingRecord | undefined> {
  const path = ".agent-stack/manifest.json";
  const generated = generatedFiles[path] ?? "{}";
  const existing = await readProjectFile(directory, path);
  const merged =
    existing === undefined
      ? generated
      : reconcileFile(path, existing, generated, instructions).content;
  const { ratings, suggestions } = JSON.parse(merged) as Partial<RatingRecord>;
  return ratings === undefined ? undefined : { ratings, suggestions: suggestions ?? [] };
}

/** Example code, which a new project starts with and an existing project does not need. */
const mergeOnlyExclusions = new Set([
  "src/index.ts",
  "src/ids.ts",
  "src/ranking.ts",
  "src/poll.ts",
  "tests/index.test.ts",
  "tests/ids.test.ts",
  "tests/result.test.ts",
  "tests/ranking.test.ts",
  "tests/poll.test.ts",
]);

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

async function planMerge(
  directory: string,
  files: Readonly<Record<string, string>>,
  instructions: readonly InstructionId[],
): Promise<{ readonly files: Record<string, string>; readonly conflicts: readonly string[] }> {
  const planned: Record<string, string> = {};
  const conflicts: string[] = [];

  for (const [relativePath, generatedContent] of Object.entries(files)) {
    const destination = resolve(directory, relativePath);
    await assertSafeDestination(directory, relativePath, destination);
    const existingContent = await readExistingFile(destination);

    if (existingContent === undefined) {
      planned[relativePath] = prepareNewFile(relativePath, generatedContent);
      continue;
    }
    const reconciliation = reconcileFile(
      relativePath,
      existingContent,
      generatedContent,
      instructions,
    );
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
