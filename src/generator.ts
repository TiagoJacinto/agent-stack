import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import type { FeatureSelection } from "./catalog.js";
import { parseJsonObject, prepareNewFile, reconcileFile, replaceSection } from "./merge.js";
import { projectFiles } from "./project-template.js";
import {
  agentInstructionsSection,
  mergeRatingRecords,
  readmeRatingsSection,
  readRatingRecord,
  type RatingRecord,
} from "./ratings.js";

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
  const files = projectFiles(projectName, options.selection, { examples: true });
  await mkdir(directory, { recursive: true });
  await writeFiles(directory, files);

  const rating = options.selection.mode === "features" ? options.selection.rating : undefined;
  return { directory, files: Object.keys(files).sort(), rating };
}

export async function mergeProject(options: GenerateProjectOptions): Promise<GeneratedProject> {
  const directory = resolve(options.targetDirectory);
  await ensureTargetDirectoryExists(directory);

  const projectName = normalizePackageName(basename(directory));
  const { selection } = options;
  const recorded = await readRecordedProject(directory);
  const rating = mergeRatingRecords(
    recorded.rating,
    selection.mode === "features" ? selection.rating : undefined,
    [...selection.features, ...recorded.features],
  );
  const files = projectFiles(projectName, selection, { examples: false, rating });
  const sections: readonly SectionChange[] = [
    {
      path: "README.md",
      previous: readmeRatingsSection(recorded.rating),
      next: readmeRatingsSection(rating),
    },
    {
      path: "AGENTS.md",
      previous: agentInstructionsSection(recorded.rating),
      next: agentInstructionsSection(rating),
    },
  ];
  const changes = await planMerge(directory, files, sections, rating !== undefined);

  if (changes.conflicts.length > 0) {
    throw new MergeConflictError(changes.conflicts);
  }

  await writeFiles(directory, changes.files);
  return { directory, files: Object.keys(changes.files).sort(), rating };
}

/** What the existing manifest says the project already has. */
async function readRecordedProject(
  directory: string,
): Promise<{ readonly features: readonly unknown[]; readonly rating: RatingRecord | undefined }> {
  const path = ".agent-stack/manifest.json";
  const destination = resolve(directory, path);
  await assertSafeDestination(directory, path, destination);
  const content = await readExistingFile(destination);
  if (content === undefined) return { features: [], rating: undefined };
  const manifest = parseJsonObject(path, content);
  return {
    features: Array.isArray(manifest.features) ? manifest.features : [],
    rating: readRatingRecord(manifest),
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

/** A section that rating records put in a file, as it was and as it should be. */
interface SectionChange {
  readonly path: string;
  readonly previous: string;
  readonly next: string;
}

/**
 * A file this run generates is reconciled with the existing one. A file it does not generate is
 * read only to change a section an earlier run wrote there.
 */
async function planMerge(
  directory: string,
  files: Readonly<Record<string, string>>,
  sections: readonly SectionChange[],
  rated: boolean,
): Promise<{ readonly files: Record<string, string>; readonly conflicts: readonly string[] }> {
  const planned: Record<string, string> = {};
  const conflicts: string[] = [];
  const outdated = sections.filter(({ previous, next }) => previous !== "" && previous !== next);
  const paths = new Set([...Object.keys(files), ...outdated.map(({ path }) => path)]);

  for (const relativePath of paths) {
    const generatedContent = files[relativePath];
    const destination = resolve(directory, relativePath);
    await assertSafeDestination(directory, relativePath, destination);
    const existingContent = await readExistingFile(destination);

    if (existingContent === undefined) {
      if (generatedContent !== undefined) {
        planned[relativePath] = prepareNewFile(relativePath, generatedContent);
      }
      continue;
    }
    const section = outdated.find(({ path }) => path === relativePath);
    const current =
      section === undefined
        ? existingContent
        : replaceSection(
            existingContent,
            section.previous,
            // A regenerated file gets the new section with the rest of its block.
            generatedContent === undefined ? section.next : "",
          );
    const reconciliation =
      generatedContent === undefined
        ? { content: current, conflicts: [] }
        : reconcileFile(relativePath, current, generatedContent, { keepLineEndings: rated });
    conflicts.push(...reconciliation.conflicts);
    if (reconciliation.conflicts.length === 0 && reconciliation.content !== existingContent) {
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
