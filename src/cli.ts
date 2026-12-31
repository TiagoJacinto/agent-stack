#!/usr/bin/env node

import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { resolve } from "node:path";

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
  interactiveSelectionState,
  selectionWarnings,
  type LinterFeatureId,
  type OptionalFeatureId,
} from "./catalog.js";
import {
  acceptedValues,
  checkDeclined,
  isInstruction,
  parseDeclined,
  parseRating,
  ratingDefinitions,
  ratingNames,
  ratingRecord,
  ratingReport,
  suggestions,
  type RatingName,
  type Ratings,
  type Suggestion,
  type SuggestionId,
} from "./ratings.js";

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
  /** Asks a rating or suggestion question, which piped input has to reach. */
  readonly askAboutRatings: (prompt: string) => Promise<string>;
  /** Whether piped input ended before one of those questions. */
  readonly endedDuringRatings: () => boolean;
  readonly close: () => void;
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const preselectedFeatures =
    options.features === undefined ? [] : parseFeatureList(options.features);
  // Interactively, an unrated rating can still be answered, unless a preset skips the questions.
  const unasked =
    options.nonInteractive || options.preset !== undefined
      ? []
      : ratingNames.filter((name) => options.ratings[name] === undefined);
  checkDeclined(options.without, options.ratings, preselectedFeatures, unasked);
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
    const targetDirectory =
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
      if (options.command === "create") {
        await ensureTargetDirectoryIsEmpty(targetDirectory);
      }
      let requestedSelection;
      if (options.preset === undefined) {
        const chosen = await promptForFeatures(input, options, preselectedFeatures);
        ({ ratings, declined } = chosen);
        requestedSelection = chosen.selection;
      } else {
        requestedSelection = selectPreset(options.preset, options.packageManager);
      }
      selection = await confirmSelectionWarnings(input, requestedSelection, false);
    }
    if (input.endedDuringRatings()) {
      throw new Error(
        "The input ended before the project ratings questions were answered. Nothing was written.",
      );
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
    stdout.write(
      `${options.command === "create" ? "Created" : "Merged"} ${result.directory} with ${origin} (${result.files.length} files).\n` +
        result.notices.map((notice) => `Not checked yet: ${notice}\n`).join("") +
        `Next: cd ${targetDirectory} && ${selection.packageManager} install && ${selection.packageManager} check\n`,
    );
  } finally {
    input.close();
  }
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
    if (name === undefined && nonInteractive) {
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

async function promptForFeatures(
  input: InputReader,
  options: CliOptions,
  preselectedFeatures: readonly OptionalFeatureId[],
) {
  const packageManager =
    options.packageManager === undefined
      ? await promptForPackageManager(input)
      : selectPackageManager(options.packageManager);
  const ratings = await promptForRatings(input, options.ratings);
  checkDeclined(options.without, ratings, preselectedFeatures);
  const suggested = suggestions(ratings);
  const declined = new Set(options.without);
  stdout.write("Select optional features. Type y to include each feature.\n");
  const requested = [...new Set(preselectedFeatures)];
  const selected = createFeatureSelection(requested, packageManager).features.filter(
    (feature): feature is OptionalFeatureId => featureCatalog.some(({ id }) => id === feature),
  );
  for (const feature of featureCatalog.filter(({ parent }) => parent === null)) {
    await promptForFeature(feature, { input, selected, requested, suggested, declined, depth: 0 });
  }
  if (selected.includes("ultracite") && !hasSelectedLinter(selected)) {
    const backend = await promptForUltraciteBackend(input);
    selected.push(backend);
    requested.push(backend);
  }
  for (const suggestion of suggested) {
    if (isInstruction(suggestion.id) && !declined.has(suggestion.id)) {
      const accepted = await confirmSuggestion(input, suggestion.id, suggestion);
      if (!accepted) declined.add(suggestion.id);
    }
  }
  const selection = createFeatureSelection(
    withSuggestions(requested, suggested, declined),
    packageManager,
  );
  return { selection, ratings, declined };
}

async function promptForRatings(input: InputReader, given: Ratings): Promise<Ratings> {
  let ratings = given;
  for (const name of ratingNames.filter((candidate) => given[candidate] === undefined)) {
    const value = await promptForRating(input, name);
    if (value !== undefined) ratings = { ...ratings, [name]: value };
  }
  return ratings;
}

async function promptForRating(input: InputReader, name: RatingName): Promise<number | undefined> {
  const { question, anchors } = ratingDefinitions[name];
  stdout.write(
    `${question}\n${anchors.map(([value, anchor]) => `  ${value} - ${anchor}`).join("\n")}\n`,
  );
  for (;;) {
    const response = (await input.askAboutRatings(`${name} (${acceptedValues}) [skip]: `)).trim();
    if (/^(|skip|no?)$/i.test(response)) return undefined;
    try {
      return parseRating(response, name);
    } catch (error) {
      stdout.write(`\n${(error as Error).message}\n`);
    }
  }
}

async function confirmSuggestion(
  input: InputReader,
  label: string,
  { rating, value }: Suggestion,
  indent = "",
): Promise<boolean> {
  const response = (
    await input.askAboutRatings(
      `${indent}Include ${label}? (suggested by ${rating} ${value}) [Y/n]: `,
    )
  ).trim();
  return !/^no?$/i.test(response);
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

async function promptForPackageManager(input: InputReader): Promise<PackageManager> {
  stdout.write("Choose a package manager:\n  (*) pnpm\n  ( ) Bun\n");
  const response = (await input.ask("Package manager [1]: ")).trim().toLowerCase();
  if (response.length === 0 || response === "1" || response === "pnpm") return packageManagers[0];
  if (response === "2" || response === "bun") return packageManagers[1];
  throw new Error(
    `Unknown package manager "${response}". Available: ${packageManagers.join(", ")}.`,
  );
}

function hasSelectedLinter(selected: readonly OptionalFeatureId[]): boolean {
  return linterFeatures.some((linter) => selected.includes(linter));
}

async function promptForUltraciteBackend(input: InputReader): Promise<LinterFeatureId> {
  stdout.write("Choose Ultracite's backend:\n  1. Oxlint (default)\n  2. ESLint\n");
  const response = (await input.ask("Backend [1]: ")).trim().toLowerCase();
  if (response.length === 0 || response === "1" || response === "oxlint") return "oxlint";
  if (response === "2" || response === "eslint") return "eslint";
  throw new Error(`Unknown Ultracite backend "${response}". Available backends: oxlint, eslint.`);
}

type FeatureDefinition = (typeof featureCatalog)[number];

interface FeaturePromptState {
  readonly input: InputReader;
  readonly selected: OptionalFeatureId[];
  readonly requested: OptionalFeatureId[];
  readonly suggested: readonly Suggestion[];
  readonly declined: Set<SuggestionId>;
  readonly depth: number;
}

async function promptForFeature(
  feature: FeatureDefinition,
  state: FeaturePromptState,
): Promise<void> {
  const capabilityState = interactiveSelectionState(state.requested)[feature.id];
  if (state.selected.includes(feature.id)) {
    if (capabilityState?.locked) {
      stdout.write(
        `${"  ".repeat(state.depth)}${feature.label} (selected automatically; locked)\n`,
      );
    }
    for (const child of featureCatalog.filter(({ parent }) => parent === feature.id)) {
      await promptForFeature(child, { ...state, depth: state.depth + 1 });
    }
    return;
  }

  if (state.declined.has(feature.id)) return;
  const indent = "  ".repeat(state.depth);
  const suggestion = state.suggested.find(({ id }) => id === feature.id);
  const incompatibleNote = capabilityState?.incompatible
    ? " (incompatible with current selection; unavailable)"
    : "";
  if (suggestion === undefined) {
    const response = (
      await state.input.ask(`${indent}Include ${feature.label}?${incompatibleNote} [y/N]: `)
    ).trim();
    if (!/^y(es)?$/i.test(response)) return;
    if (capabilityState?.incompatible) {
      createFeatureSelection([...state.requested, feature.id]);
    }
  } else if (!(await confirmSuggestion(state.input, feature.label, suggestion, indent))) {
    state.declined.add(feature.id);
    return;
  }

  const previouslySelected = new Set(state.selected);
  state.selected.push(feature.id);
  state.requested.push(feature.id);
  const updatedState = interactiveSelectionState(state.requested);
  for (const candidate of featureCatalog) {
    if (
      candidate.id !== feature.id &&
      !previouslySelected.has(candidate.id) &&
      updatedState[candidate.id]?.locked
    ) {
      state.selected.push(candidate.id);
      stdout.write(`${indent}  ${candidate.label} (selected automatically; locked)\n`);
    }
  }
  for (const child of featureCatalog.filter(({ parent }) => parent === feature.id)) {
    await promptForFeature(child, { ...state, depth: state.depth + 1 });
  }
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
      endedDuringRatings: () => false,
      close: () => undefined,
    };
  }

  if (stdin.isTTY) {
    const terminal = createInterface({ input: stdin, output: stdout });
    const ask = (prompt: string) => terminal.question(prompt);
    return {
      ask,
      askAboutRatings: ask,
      endedDuringRatings: () => false,
      close: () => terminal.close(),
    };
  }

  const lines = (await readPipedInput()).split(/\r?\n/);
  // A final newline ends the last answer. It is not another, blank one.
  if (lines.at(-1) === "") lines.pop();
  let index = 0;
  let endedDuringRatings = false;
  const ask = async (prompt: string) => {
    stdout.write(prompt);
    return lines[index++] ?? "";
  };
  return {
    ask,
    askAboutRatings: (prompt) => {
      if (index >= lines.length) endedDuringRatings = true;
      return ask(prompt);
    },
    endedDuringRatings: () => endedDuringRatings,
    close: () => undefined,
  };
}

function readPipedInput(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    stdin.setEncoding("utf8");
    stdin.on("data", (chunk: string | Buffer) => {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
    });
    stdin.on("end", () => resolve(chunks.join("")));
    stdin.on("error", reject);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`create-better-agent-stack: ${message}\n`);
  process.exitCode = 1;
});
