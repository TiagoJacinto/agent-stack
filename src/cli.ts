#!/usr/bin/env node

import { createInterface } from "node:readline/promises";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { stdin, stdout } from "node:process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { ensureTargetDirectoryIsEmpty, generateProject, mergeProject } from "./generator.js";
import {
  createFeatureSelection,
  featureCatalog,
  linterFeatures,
  packageManagers,
  type PackageManager,
  presetSelection,
  presets,
  omitFeatures,
  selectionWarnings,
  type OptionalFeatureId,
} from "./catalog.js";
import {
  checkDeclined,
  isInstruction,
  parseDeclined,
  parseRating,
  ratingNames,
  ratingRecord,
  ratingReport,
  suggestions,
  type Ratings,
  type Suggestion,
  type SuggestionId,
} from "./ratings.js";
import { runConfigurator } from "./configurator.js";

const require = createRequire(import.meta.url);
const packageVersion = readPackageVersion(require("../package.json"));
const executeFile = promisify(execFile);

function readPackageVersion(loaded: unknown): string {
  if (
    loaded !== null &&
    typeof loaded === "object" &&
    "version" in loaded &&
    typeof loaded.version === "string"
  ) {
    return loaded.version;
  }
  throw new Error("package.json has no version string.");
}

interface CliOptions {
  readonly command: "create" | "merge";
  readonly targetDirectory: string | undefined;
  readonly name: string | undefined;
  readonly preset: string | undefined;
  readonly features: string | undefined;
  readonly packageManager: string | undefined;
  readonly nonInteractive: boolean;
  readonly ratings: Ratings;
  readonly without: readonly SuggestionId[];
}

interface InputReader {
  readonly ask: (prompt: string) => Promise<string>;
  readonly askAboutRatings: (prompt: string) => Promise<string>;
  readonly close: () => void;
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    stdout.write(
      "Usage: create-better-agent-stack [create|merge] [directory] [options]\n\n" +
        "Interactive commands open a one-screen terminal configurator. It does not work well in every terminal. Non-TTY commands require flags and never prompt.\n" +
        "If the screen looks wrong, cancel and rerun with --no-interactive plus --preset or --features.\n" +
        "Options: --name <name> --preset <minimum|low|medium|high|maximum> --features <ids> --package-manager <pnpm|bun> --no-interactive\n" +
        "Ratings: --danger --complexity --vagueness --exposure --without <ids>\n",
    );
    return;
  }
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    stdout.write(`${packageVersion}\n`);
    return;
  }
  let options = parseArguments(process.argv.slice(2));
  const preselectedFeatures =
    options.features === undefined ? [] : parseFeatureList(options.features);
  // Interactively, an unrated rating can still be answered, unless a preset skips the questions.
  const unasked =
    options.nonInteractive || options.preset !== undefined
      ? []
      : ratingNames.filter((name) => options.ratings[name] === undefined);
  checkDeclined(options.without, options.ratings, preselectedFeatures, unasked);
  if (
    !options.nonInteractive &&
    !stdin.isTTY &&
    (options.preset !== undefined ||
      options.features !== undefined ||
      Object.keys(options.ratings).length > 0)
  ) {
    options = { ...options, nonInteractive: true };
  }
  if (!options.nonInteractive && !stdin.isTTY) {
    throw new Error("Interactive configuration requires a TTY. Use --no-interactive with flags.");
  }
  const needsInput =
    !options.nonInteractive &&
    (options.command === "create"
      ? options.name === undefined || options.preset === undefined
      : options.targetDirectory === undefined || options.preset === undefined);
  const input = await createInputReader(needsInput);

  try {
    const projectName =
      options.command === "create"
        ? (options.name ?? (await input.ask("Project name: ")).trim())
        : undefined;
    if (projectName !== undefined) validateProjectName(projectName);
    let targetDirectory =
      options.command === "create"
        ? resolve(projectName ?? "")
        : (options.targetDirectory ??
          (options.nonInteractive ? undefined : (await input.ask("Project directory: ")).trim()));
    if (targetDirectory === undefined || targetDirectory.length === 0) {
      throw new Error("Project directory is required.");
    }
    let selection: ReturnType<typeof createFeatureSelection> | ReturnType<typeof selectPreset>;
    let ratings = options.ratings;
    let declined: ReadonlySet<SuggestionId> = new Set(options.without);
    if (options.nonInteractive) {
      const requestedSelection = selectNonInteractive(options, preselectedFeatures);
      selection = await confirmSelectionWarnings(input, requestedSelection, true);
      if (options.command === "create") {
        await ensureTargetDirectoryIsEmpty(targetDirectory);
      }
    } else {
      const configured = await runConfigurator({
        command: options.command,
        name: projectName,
        targetDirectory,
        preset: options.preset,
        features: preselectedFeatures,
        packageManager: options.packageManager,
        ratings: options.ratings,
        without: options.without,
      });
      ratings = configured.ratings;
      const requestedSelection = configured.selection;
      targetDirectory =
        options.command === "create"
          ? resolve(configured.targetDirectory)
          : configured.targetDirectory;
      if (options.command === "create") await ensureTargetDirectoryIsEmpty(targetDirectory);
      declined = new Set(options.without);
      selection = await confirmSelectionWarnings(input, requestedSelection, false);
    }
    const rating = ratingRecord(ratings, selection.features, declined);
    if (selection.mode === "features") selection = { ...selection, rating };
    const result =
      options.command === "create"
        ? await generateProject({ targetDirectory, selection })
        : await mergeProject({ targetDirectory, selection });
    const origin =
      selection.mode === "preset"
        ? `the ${capitalize(selection.preset)} preset`
        : "selected features";

    if (rating !== undefined) {
      const report = ratingReport(rating, result.rating ?? rating, selection.features, declined);
      stdout.write(`Suggestions from project ratings:\n${report.join("\n")}\n`);
    }
    await installAndCheck(result.directory, selection.packageManager);
    const recreate =
      selection.mode === "preset"
        ? `create-better-agent-stack ${options.command} ${options.command === "merge" ? targetDirectory : `--name ${projectName ?? targetDirectory.split("/").at(-1)}`} --preset ${selection.preset} --package-manager ${selection.packageManager}`
        : `create-better-agent-stack ${options.command} ${options.command === "merge" ? targetDirectory : `--name ${projectName ?? targetDirectory.split("/").at(-1)}`} --features ${selection.requested.join(",") || "none"} --package-manager ${selection.packageManager}`;
    stdout.write(
      `${options.command === "create" ? "Created" : "Merged"} ${result.directory} with ${origin} (${result.files.length} files).\n` +
        result.notices.map((notice) => `Not checked yet: ${notice}\n`).join("") +
        `Recreate: ${recreate}\n`,
    );
  } finally {
    input.close();
  }
}

async function installAndCheck(directory: string, packageManager: PackageManager): Promise<void> {
  const command = packageManager === "bun" ? "bun" : "pnpm";
  // Merge has just edited package.json. A frozen lockfile, the CI default, cannot match yet.
  const installArgs = command === "pnpm" ? ["install", "--no-frozen-lockfile"] : ["install"];
  try {
    await executeFile(command, installArgs, { cwd: directory, timeout: 120_000, encoding: "utf8" });
    await executeFile(command, ["check"], { cwd: directory, timeout: 120_000, encoding: "utf8" });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const stderr = commandErrorText(error);
    throw new Error(
      `Generated project verification failed after install/check: ${detail}${stderr === "" ? "" : `\n${stderr}`}`,
    );
  }
}

function commandErrorText(error: unknown): string {
  if (error === null || typeof error !== "object" || !("stderr" in error)) return "";
  const stderr = error.stderr;
  if (typeof stderr === "string") return stderr.trim();
  if (stderr instanceof Uint8Array) return new TextDecoder().decode(stderr).trim();
  return "";
}

function parseArguments(arguments_: readonly string[]): CliOptions {
  const firstArgument = arguments_[0];
  const hasExplicitCommand = firstArgument === "create" || firstArgument === "merge";
  const command: CliOptions["command"] = hasExplicitCommand ? firstArgument : "create";
  let targetDirectory: string | undefined;
  let name: string | undefined;
  let preset: string | undefined;
  let features: string | undefined;
  let packageManager: string | undefined;
  let nonInteractive = false;
  let ratings: Ratings = {};
  let without: readonly SuggestionId[] = [];

  for (let index = hasExplicitCommand ? 1 : 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--no-interactive") {
      nonInteractive = true;
      continue;
    }
    const option = argument?.match(
      /^--(name|preset|features|package-manager|without|danger|complexity|vagueness|exposure)(?:=(.*))?$/,
    );
    if (option !== null && option !== undefined) {
      const optionName = option[1];
      const inlineValue = option[2];
      const value = inlineValue ?? arguments_[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Option --${optionName} requires a value.`);
      }
      if (inlineValue === undefined) index += 1;
      if (optionName === "name") name = value;
      if (optionName === "preset") preset = value;
      if (optionName === "features") features = value;
      if (optionName === "package-manager") packageManager = value;
      if (optionName === "without") {
        without = [...new Set([...without, ...parseDeclined(value)])];
      }
      const rating = ratingNames.find((candidate) => candidate === optionName);
      if (rating !== undefined) {
        ratings = { ...ratings, [rating]: parseRating(value, `--${rating}`) };
      }
      continue;
    }
    if (argument?.startsWith("-")) {
      throw new Error(`Unknown option: ${argument}`);
    }
    if (targetDirectory !== undefined) {
      throw new Error(`Unexpected argument: ${argument}`);
    }
    targetDirectory = argument;
  }

  if (command === "create") {
    if (targetDirectory !== undefined) {
      throw new Error(
        `Unexpected destination "${targetDirectory}"; use --name instead of a destination.`,
      );
    }
    const impliedNonInteractive =
      nonInteractive ||
      preset !== undefined ||
      features !== undefined ||
      Object.keys(ratings).length > 0 ||
      without.length > 0;
    if (name === undefined && impliedNonInteractive) {
      throw new Error("--name is required when creating a project non-interactively.");
    }
    if (name !== undefined) validateProjectName(name);
  } else if (name !== undefined) {
    throw new Error("--name can only be used when creating a project.");
  }
  if (preset !== undefined && features !== undefined) {
    throw new Error("--preset and --features cannot be combined.");
  }
  if (preset !== undefined && (Object.keys(ratings).length > 0 || without.length > 0)) {
    throw new Error(
      "--preset and rating options (--danger, --complexity, --vagueness, --exposure, --without) cannot be combined.",
    );
  }
  return {
    command,
    targetDirectory,
    name,
    preset,
    features,
    packageManager,
    nonInteractive,
    ratings,
    without,
  };
}

function validateProjectName(name: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error(`Invalid project name "${name}". Use lowercase letters, numbers, and hyphens.`);
  }
}

function selectPreset(value: string, packageManagerValue?: string) {
  if (!(presets as readonly string[]).includes(value)) {
    throw new Error(`Unknown preset "${value}". Available presets: ${presets.join(", ")}.`);
  }
  return presetSelection(
    value as (typeof presets)[number],
    selectPackageManager(packageManagerValue),
  );
}

export function selectNonInteractive(
  options: CliOptions,
  requestedFeatures: readonly OptionalFeatureId[],
) {
  if (options.preset !== undefined && options.features !== undefined) {
    throw new Error("A preset and individual features cannot be combined.");
  }

  const packageManager = selectPackageManager(options.packageManager);
  if (options.preset !== undefined) return selectPreset(options.preset, packageManager);

  if (options.features === undefined && Object.keys(options.ratings).length === 0) {
    throw new Error(
      "A preset or explicit feature selection is required in non-interactive mode. A rating also selects features.",
    );
  }
  const requested = withSuggestions(
    requestedFeatures,
    suggestions(options.ratings),
    new Set(options.without),
  );
  const selection = createFeatureSelection(requested, packageManager);
  if (requested.includes("ultracite") && !hasSelectedLinter(requested)) {
    const withDefaultBackend = createFeatureSelection([...requested, "oxlint"], packageManager);
    return { ...withDefaultBackend, requested: selection.requested };
  }
  return selection;
}

/** Accepted instructions live in AGENTS.md, which the agent-context feature generates. */
function withSuggestions(
  requested: readonly OptionalFeatureId[],
  suggested: readonly Suggestion[],
  declined: ReadonlySet<SuggestionId>,
): OptionalFeatureId[] {
  const accepted = suggested.map(({ id }) => id).filter((id) => !declined.has(id));
  return [
    ...new Set([...requested, ...accepted.map((id) => (isInstruction(id) ? "agent-context" : id))]),
  ];
}

function selectPackageManager(value?: string): PackageManager {
  if (value === undefined) return packageManagers[0];
  if ((packageManagers as readonly string[]).includes(value)) {
    return value as PackageManager;
  }
  throw new Error(`Unknown package manager "${value}". Available: ${packageManagers.join(", ")}.`);
}

function capitalize(value: string): string {
  return `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`;
}

function parseFeatureList(value: string): OptionalFeatureId[] {
  const names = value.split(",").map((feature) => feature.trim());
  if (names.some((feature) => feature.length === 0)) {
    throw new Error("Feature selection must be a comma-separated list or `none`.");
  }
  if (names.length === 1 && names[0] === "none") return [];
  if (names.includes("none")) {
    throw new Error('"none" must be used by itself as the feature selection.');
  }
  for (const name of names) {
    if (!featureCatalog.some(({ id }) => id === name)) {
      throw new Error(`Unknown feature "${name}".`);
    }
  }
  return [...new Set(names)] as OptionalFeatureId[];
}

function hasSelectedLinter(selected: readonly OptionalFeatureId[]): boolean {
  return linterFeatures.some((linter) => selected.includes(linter));
}

async function confirmSelectionWarnings(
  input: InputReader,
  selection: ReturnType<typeof createFeatureSelection> | ReturnType<typeof selectPreset>,
  nonInteractive: boolean,
) {
  const warnings = selectionWarnings(selection);
  if (warnings.length === 0) return selection;
  if (nonInteractive) {
    throw new Error(
      `Unsupported feature combination: ${warnings.map(({ message }) => message).join(" ")}`,
    );
  }

  for (const warning of warnings) stdout.write(`Warning: ${warning.message}\n`);
  const response = (await input.ask("Continue without unsupported features? [y/N]: ")).trim();
  if (!/^y(es)?$/i.test(response)) {
    throw new Error("Generation cancelled.");
  }

  return omitFeatures(
    selection,
    warnings.flatMap(({ omitted }) => omitted),
  );
}

async function createInputReader(needsInput: boolean): Promise<InputReader> {
  if (!needsInput) {
    return {
      ask: async () => "",
      askAboutRatings: async () => "",
      close: () => undefined,
    };
  }

  if (stdin.isTTY) {
    const terminal = createInterface({ input: stdin, output: stdout });
    const ask = (prompt: string) => terminal.question(prompt);
    return {
      ask,
      askAboutRatings: ask,
      close: () => terminal.close(),
    };
  }
  throw new Error("Interactive configuration requires a TTY. Use --no-interactive with flags.");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`create-better-agent-stack: ${message}\n`);
  process.exitCode = 1;
});
