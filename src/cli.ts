#!/usr/bin/env node

import { createInterface } from "node:readline/promises";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { stdin, stdout } from "node:process";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { ensureTargetDirectoryIsEmpty, generateProject, mergeProject } from "./generator.js";
import {
  combinedPresetSelection,
  combinedRequested,
  createFeatureSelection,
  featureCatalog,
  linterFeatures,
  packageManagers,
  parsePresetList,
  type PackageManager,
  omitFeatures,
  refuseRequiredRemovals,
  selectionWarnings,
  type FeatureSelection,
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

const require = createRequire(import.meta.url);
const packageVersion = readPackageVersion(require("../package.json"));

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
        "Interactive commands open a one-screen OpenTUI configurator on Bun (>=1.3.14). Non-TTY commands require flags and never prompt.\n" +
        "Flag-only use stays available on Node (>=24). If the screen looks wrong, cancel and rerun with --no-interactive plus --preset or --features.\n" +
        "Options: --name <name> --preset <minimum|low|medium|high|maximum|web-app|control-plane|ui-kit|browser-tests> --features <ids> --package-manager <pnpm|bun> --no-interactive\n" +
        "A --preset value is a comma-separated list: at most one strictness level, plus any Include presets.\n" +
        "Ratings: --danger --complexity --vagueness --exposure --without <ids>\n" +
        "The default package manager is pnpm and must already be on PATH. If it is missing, the generated project is kept and the command exits 1.\n",
    );
    return;
  }
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    stdout.write(`${packageVersion}\n`);
    return;
  }
  let options = parseArguments(process.argv.slice(2));
  if (options.preset !== undefined) selectPreset(options.preset, options.packageManager);
  if (options.packageManager !== undefined) selectPackageManager(options.packageManager);
  const preselectedFeatures =
    options.features === undefined ? [] : parseFeatureList(options.features);
  if (!options.nonInteractive && hasCompleteFlags(options)) {
    options = { ...options, nonInteractive: true };
  }
  if (
    !options.nonInteractive &&
    !stdin.isTTY &&
    (options.preset !== undefined ||
      options.features !== undefined ||
      Object.keys(options.ratings).length > 0 ||
      options.without.length > 0)
  ) {
    options = { ...options, nonInteractive: true };
  }
  if (options.command === "create" && options.name === undefined && options.nonInteractive) {
    throw new Error("--name is required when creating a project non-interactively.");
  }
  // Interactively, an unrated rating can still be answered, unless a preset skips the questions.
  const unasked =
    options.nonInteractive || options.preset !== undefined || !stdin.isTTY
      ? []
      : ratingNames.filter((name) => options.ratings[name] === undefined);
  const presetFeatures =
    options.preset === undefined ? [] : combinedRequested(parsePresetList(options.preset));
  checkDeclined(options.without, options.ratings, preselectedFeatures, unasked, presetFeatures);
  if (preselectedFeatures.length > 0) {
    createFeatureSelection(preselectedFeatures);
  }
  if (!options.nonInteractive && !stdin.isTTY) {
    throw new Error("Interactive configuration requires a TTY. Use --no-interactive with flags.");
  }
  const input = await createInputReader(false);

  try {
    let projectName = options.command === "create" ? options.name : undefined;
    if (projectName !== undefined) validateProjectName(projectName);
    let targetDirectory =
      options.command === "create" ? resolve(projectName ?? "my-project") : options.targetDirectory;
    if (options.command === "create" && projectName !== undefined) {
      if (targetDirectory === undefined) {
        throw new Error("--name is required when creating a project non-interactively.");
      }
      await ensureTargetDirectoryIsEmpty(targetDirectory);
    }
    if (
      options.command === "merge" &&
      options.nonInteractive &&
      (targetDirectory === undefined || targetDirectory.length === 0)
    ) {
      throw new Error("Project directory is required.");
    }
    let selection: FeatureSelection;
    let ratings = options.ratings;
    let declined: ReadonlySet<SuggestionId> = new Set(options.without);
    let packageManagerExplicit = options.packageManager !== undefined;
    if (options.nonInteractive) {
      if (options.command === "create" && projectName === undefined) {
        throw new Error("--name is required when creating a project non-interactively.");
      }
      const requestedSelection = selectNonInteractive(options, preselectedFeatures);
      selection = await confirmSelectionWarnings(input, requestedSelection, true);
      if (options.command === "create") {
        if (targetDirectory === undefined) {
          throw new Error("--name is required when creating a project non-interactively.");
        }
        await ensureTargetDirectoryIsEmpty(targetDirectory);
      }
    } else {
      await ensureInteractiveRuntime();
      const { runConfigurator } = await loadConfigurator();
      let summary = "";
      const configured = await runConfigurator({
        command: options.command,
        name: projectName,
        targetDirectory,
        preset: options.preset,
        features: preselectedFeatures,
        packageManager: options.packageManager,
        ratings: options.ratings,
        without: options.without,
        runWork: async (configuredResult, progress, signal) => {
          ratings = configuredResult.ratings;
          declined = new Set(configuredResult.declined);
          selection = configuredResult.selection;
          refuseRequiredRemovals(selection);
          packageManagerExplicit = configuredResult.packageManagerExplicit;
          if (options.command === "create") {
            projectName = configuredResult.targetDirectory;
            validateProjectName(projectName);
            targetDirectory = resolve(projectName);
            await ensureTargetDirectoryIsEmpty(targetDirectory);
          } else {
            targetDirectory = configuredResult.targetDirectory;
            if (targetDirectory.length === 0) {
              throw new Error("Project directory is required.");
            }
          }
          const rating = ratingRecord(ratings, selection.features, declined);
          if (rating !== undefined) selection = { ...selection, rating };
          if (targetDirectory === undefined || targetDirectory.length === 0) {
            throw new Error(
              options.command === "merge"
                ? "Project directory is required."
                : "Project name is required.",
            );
          }
          progress({ files: "running" });
          const result =
            options.command === "create"
              ? await generateProject({ targetDirectory, selection })
              : await mergeProject({
                  targetDirectory,
                  selection,
                  packageManagerExplicit,
                });
          progress({ files: "done" });
          const packageManager = result.packageManager;
          if (packageManager === "pnpm" && !executableOnPath("pnpm")) {
            progress({
              install: "failed",
              check: "skipped",
              detail: "pnpm is not installed.",
            });
            throw new Error(missingPnpmMessage(result.directory));
          }
          await installAndCheck(result.directory, packageManager, progress, signal);
          const origin =
            selection.mode === "preset"
              ? `the ${(selection.presets ?? [selection.preset]).filter(Boolean).join(", ")} preset`
              : "selected features";
          const recreate = recreateCommand({
            command: options.command,
            targetDirectory,
            projectName,
            selection: { ...selection, packageManager },
            ratings,
            declined,
          });
          const report =
            rating === undefined
              ? ""
              : "Suggestions from project ratings:\n" +
                ratingReport(rating, result.rating ?? rating, selection.features, declined).join(
                  "\n",
                ) +
                "\n";
          summary =
            report +
            `${options.command === "create" ? "Created" : "Merged"} ${result.directory} with ${origin} using ${packageManager} (${result.files.length} files).\n` +
            result.notices.map((notice) => `Not checked yet: ${notice}\n`).join("") +
            `Recreate: ${recreate}\n`;
        },
      });
      ratings = configured.ratings;
      declined = new Set(configured.declined);
      selection = configured.selection;
      packageManagerExplicit = configured.packageManagerExplicit;
      stdout.write(summary);
      return;
    }
    refuseRequiredRemovals(selection);
    const rating = ratingRecord(ratings, selection.features, declined);
    if (rating !== undefined) selection = { ...selection, rating };
    if (targetDirectory === undefined || targetDirectory.length === 0) {
      throw new Error(
        options.command === "merge"
          ? "Project directory is required."
          : "Project name is required.",
      );
    }
    const result =
      options.command === "create"
        ? await generateProject({ targetDirectory, selection })
        : await mergeProject({
            targetDirectory,
            selection,
            packageManagerExplicit,
          });
    const origin =
      selection.mode === "preset"
        ? `the ${(selection.presets ?? [selection.preset]).filter(Boolean).join(", ")} preset`
        : "selected features";

    if (rating !== undefined) {
      const report = ratingReport(rating, result.rating ?? rating, selection.features, declined);
      stdout.write(`Suggestions from project ratings:\n${report.join("\n")}\n`);
    }
    const packageManager = result.packageManager;
    const recreate = recreateCommand({
      command: options.command,
      targetDirectory,
      projectName,
      selection: { ...selection, packageManager },
      ratings,
      declined,
    });
    const created =
      `${options.command === "create" ? "Created" : "Merged"} ${result.directory} with ${origin} using ${packageManager} (${result.files.length} files).\n` +
      result.notices.map((notice) => `Not checked yet: ${notice}\n`).join("");
    if (packageManager === "pnpm" && !executableOnPath("pnpm")) {
      stdout.write(created + missingPnpmMessage(result.directory) + `Recreate: ${recreate}\n`);
      process.exitCode = 1;
      return;
    }
    try {
      await installAndCheck(result.directory, packageManager);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${detail}\nThe project remains at ${result.directory}.\nRetry:\n${retryCommands(result.directory, packageManager)}`,
      );
    }
    stdout.write(`${created}Recreate: ${recreate}\n`);
  } finally {
    input.close();
  }
}

async function installAndCheck(
  directory: string,
  packageManager: PackageManager,
  progress?: (update: import("./configurator.js").ProgressUpdate) => void,
  signal?: AbortSignal,
): Promise<void> {
  let installed = false;
  const run = async (args: string[]) => {
    signal?.throwIfAborted();
    await new Promise<void>((resolveRun, rejectRun) => {
      const processGroup = signal !== undefined && process.platform !== "win32";
      const child = spawn(packageManager, args, {
        cwd: directory,
        detached: processGroup,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      let timedOut = false;
      const append = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-1_000_000);
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      const sendSignal = (signalName: NodeJS.Signals) => {
        try {
          if (processGroup && child.pid !== undefined) process.kill(-child.pid, signalName);
          else child.kill(signalName);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      const stop = () => {
        sendSignal("SIGTERM");
        setTimeout(() => sendSignal("SIGKILL"), 1_000).unref();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, 120_000);
      signal?.addEventListener("abort", stop, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
      };
      child.once("error", (error) => {
        cleanup();
        rejectRun(error);
      });
      child.once("close", (code, terminated) => {
        cleanup();
        if (code === 0 && !timedOut && !signal?.aborted) resolveRun();
        else
          rejectRun(
            new Error(
              `${packageManager} ${args.join(" ")} ${timedOut ? "timed out" : signal?.aborted ? "was cancelled" : `exited ${code ?? terminated}`}\n${stripVTControlCharacters(output).trim()}`,
            ),
          );
      });
    });
  };
  try {
    progress?.({ install: "running" });
    await run(
      packageManager === "bun"
        ? ["install"]
        : ["install", "--no-frozen-lockfile", "--prefer-offline"],
    );
    installed = true;
    progress?.({ install: "done", check: "running" });
    await run(["check"]);
    progress?.({ check: "done" });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    progress?.(installed ? { check: "failed" } : { install: "failed", check: "skipped" });
    const output = commandErrorText(error);
    const extra = output !== "" && !detail.includes(output) ? `\n${output}` : "";
    throw new Error(`Generated project verification failed after install/check: ${detail}${extra}`);
  }
}

function missingPnpmMessage(directory: string): string {
  return (
    `pnpm is not on PATH, so dependencies were not installed and check was not run.\n` +
    `The generated project remains at ${directory}.\n` +
    `Install pnpm 10.11.0, then finish:\n` +
    `  npm install -g pnpm@10.11.0\n` +
    retryCommands(directory, "pnpm")
  );
}

function retryCommands(directory: string, packageManager: PackageManager): string {
  return `  cd ${shellQuote(directory)}\n  ${packageManager} install\n  ${packageManager} check\n`;
}

function commandErrorText(error: unknown): string {
  if (error === null || typeof error !== "object") return "";
  return [readCommandStream(error, "stderr"), readCommandStream(error, "stdout")]
    .filter((part) => part !== "")
    .join("\n");
}

function readCommandStream(error: object, key: "stderr" | "stdout"): string {
  if (!(key in error)) return "";
  const value = (error as { stderr?: unknown; stdout?: unknown })[key];
  if (typeof value === "string") return value.trim();
  if (value instanceof Uint8Array) return new TextDecoder().decode(value).trim();
  return "";
}

function executableOnPath(name: string): boolean {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .some((directory) => directory !== "" && existsSync(join(directory, name)));
}

function hasCompleteFlags(options: CliOptions): boolean {
  const hasSelection =
    options.preset !== undefined ||
    options.features !== undefined ||
    Object.keys(options.ratings).length > 0 ||
    options.without.length > 0;
  if (!hasSelection) return false;
  return options.command === "merge"
    ? options.targetDirectory !== undefined
    : options.name !== undefined;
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
  if (preset !== undefined) parsePresetList(preset);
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

function bunVersion(): string | undefined {
  return (globalThis as { Bun?: { version?: string } }).Bun?.version;
}

function bunMeetsMinimum(version: string): boolean {
  const parse = (value: string): number[] =>
    value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const current = parse(version);
  const minimum = parse("1.3.14");
  for (let index = 0; index < 3; index += 1) {
    const left = current[index] ?? 0;
    const right = minimum[index] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

async function loadConfigurator(): Promise<typeof import("./configurator.js")> {
  try {
    return await import("./configurator.js");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/Cannot find (?:package|module) '(?:@opentui\/|react(?:-reconciler)?)/.test(detail)) {
      throw new Error(
        `Interactive configuration requires the bundled OpenTUI and React packages. Reinstall create-better-agent-stack, or use --no-interactive with flags. ${detail}`,
        { cause: error },
      );
    }
    throw error;
  }
}

async function ensureInteractiveRuntime(): Promise<void> {
  const version = bunVersion();
  if (version !== undefined) {
    if (!bunMeetsMinimum(version)) {
      throw new Error(
        `Interactive configuration requires Bun >= 1.3.14 (found ${version}). Use --no-interactive with flags.`,
      );
    }
    return;
  }
  const cliPath = fileURLToPath(import.meta.url);
  const launched = spawnSync("bun", [cliPath, ...process.argv.slice(2)], { stdio: "inherit" });
  if (launched.error !== undefined) {
    throw new Error(
      "Interactive configuration requires Bun >= 1.3.14. Use --no-interactive with flags.",
    );
  }
  process.exit(launched.status ?? 1);
}

function validateProjectName(name: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error(`Invalid project name "${name}". Use lowercase letters, numbers, and hyphens.`);
  }
}

function selectPreset(value: string, packageManagerValue?: string) {
  return combinedPresetSelection(parsePresetList(value), selectPackageManager(packageManagerValue));
}

export function selectNonInteractive(
  options: CliOptions,
  requestedFeatures: readonly OptionalFeatureId[],
) {
  const packageManager = selectPackageManager(options.packageManager);
  const declinedFeatures = options.without.filter((id): id is OptionalFeatureId =>
    featureCatalog.some((feature) => feature.id === id),
  );
  if (options.preset !== undefined) {
    const chosen = parsePresetList(options.preset);
    const extra = withSuggestions(
      requestedFeatures,
      suggestions(options.ratings),
      new Set(options.without),
    );
    let selection = combinedPresetSelection(chosen, packageManager, extra, declinedFeatures);
    if (selection.requested.includes("ultracite") && !hasSelectedLinter(selection.requested)) {
      selection = combinedPresetSelection(
        chosen,
        packageManager,
        [...extra, "oxlint"],
        declinedFeatures,
      );
      selection = { ...selection, requested: combinedRequested(chosen, extra, declinedFeatures) };
    }
    refuseRequiredRemovals(selection);
    return selection;
  }

  if (
    options.features === undefined &&
    Object.keys(options.ratings).length === 0 &&
    options.without.length === 0
  ) {
    throw new Error(
      "A preset or explicit feature selection is required in non-interactive mode. A rating also selects features.",
    );
  }
  const requested = withSuggestions(
    requestedFeatures,
    suggestions(options.ratings),
    new Set(options.without),
  ).filter((feature) => !declinedFeatures.includes(feature));
  const selection = createFeatureSelection(requested, packageManager);
  const withOmitted =
    declinedFeatures.length === 0 ? selection : { ...selection, omitted: declinedFeatures };
  if (requested.includes("ultracite") && !hasSelectedLinter(requested)) {
    const withDefaultBackend = createFeatureSelection([...requested, "oxlint"], packageManager);
    const resolved = {
      ...withDefaultBackend,
      requested: selection.requested,
      omitted: withOmitted.omitted,
    };
    refuseRequiredRemovals(resolved);
    return resolved;
  }
  refuseRequiredRemovals(withOmitted);
  return withOmitted;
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

function recreateCommand(options: {
  readonly command: "create" | "merge";
  readonly targetDirectory: string;
  readonly projectName: string | undefined;
  readonly selection: FeatureSelection;
  readonly ratings: Ratings;
  readonly declined: ReadonlySet<SuggestionId>;
}): string {
  const target =
    options.command === "merge"
      ? shellQuote(options.targetDirectory)
      : `--name ${shellQuote(options.projectName ?? options.targetDirectory.split("/").at(-1) ?? "my-project")}`;
  const parts = ["create-better-agent-stack", options.command, target, "--no-interactive"];
  const chosen = options.selection.presets ?? [];
  if (chosen.length > 0) {
    parts.push(`--preset ${chosen.join(",")}`);
  }
  const extra = options.selection.requested.filter(
    (feature) => !combinedRequested(chosen).includes(feature),
  );
  if (chosen.length === 0) {
    const requested = options.selection.features.filter((feature): feature is OptionalFeatureId =>
      featureCatalog.some((entry) => entry.id === feature),
    );
    parts.push(`--features ${requested.join(",") || "none"}`);
  } else if (extra.length > 0) {
    parts.push(`--features ${extra.join(",")}`);
  }
  for (const name of ratingNames) {
    const value = options.ratings[name];
    if (value !== undefined) parts.push(`--${name} ${value}`);
  }
  const suggested = new Set(suggestions(options.ratings).map(({ id }) => id));
  const declined = [...options.declined].filter((id) => {
    if (options.selection.omitted.includes(id as OptionalFeatureId)) return true;
    if (!suggested.has(id)) return false;
    if (isInstruction(id)) return true;
    return !options.selection.requested.includes(id as OptionalFeatureId);
  });
  if (declined.length > 0) {
    parts.push(`--without ${declined.join(",")}`);
  }
  parts.push(`--package-manager ${options.selection.packageManager}`);
  return parts.join(" ");
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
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
  selection: FeatureSelection,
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
