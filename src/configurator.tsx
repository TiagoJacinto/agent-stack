/* @jsxImportSource @opentui/react */
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useState } from "react";

import {
  omitFeatures,
  presetSelection,
  selectionWarnings,
  type FeatureSelection,
} from "./catalog.js";
import {
  catalogTree,
  combinedRequested,
  cyclePreset,
  cycleRating,
  cycleValue,
  featureDetails,
  formatRating,
  isPackageManager,
  isPreset,
  parsePresetList,
  packageManagers,
  ratingNames,
  resolveConfiguratorSelection,
  suggestedFeatures,
  toggleConfiguratorChoice,
  type OptionalFeatureId,
  type PackageManager,
  type Preset,
  type RatingName,
  type Ratings,
} from "./configurator-model.js";
import { ScrollView } from "./opentui/scroll-view.js";
import { TreeSelect } from "./opentui/tree-select.js";
import {
  inspectMergePackageManager,
  mergePackageManagerLabel,
  type MergePackageManagerInspection,
} from "./generator.js";
import type { SuggestionId } from "./ratings.js";

export interface ConfiguratorOptions {
  readonly command: "create" | "merge";
  readonly name: string | undefined;
  readonly targetDirectory: string | undefined;
  readonly preset: string | undefined;
  readonly features: readonly OptionalFeatureId[];
  readonly packageManager: string | undefined;
  readonly ratings: Ratings;
  readonly without: readonly SuggestionId[];
}

export interface ConfiguratorResult {
  readonly targetDirectory: string;
  readonly selection: FeatureSelection;
  readonly ratings: Ratings;
  readonly declined: readonly SuggestionId[];
  /** True when `--package-manager` was passed or the user changed the manager on screen. */
  readonly packageManagerExplicit: boolean;
}

type FocusField = "tree" | "name" | "package-manager" | "preset" | RatingName;

const emptyRatings: Ratings = {};

const focusOrder: readonly FocusField[] = [
  "tree",
  "name",
  "package-manager",
  "preset",
  ...ratingNames,
];

export async function runConfigurator(options: ConfiguratorOptions): Promise<ConfiguratorResult> {
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    screenMode: "alternate-screen",
  });
  const root = createRoot(renderer);

  return new Promise((resolve, reject) => {
    let settled = false;
    const restore = (error: unknown): void => {
      cancel(error instanceof Error ? error : new Error(String(error)));
    };
    const detach = (): void => {
      process.off("uncaughtException", restore);
      process.off("unhandledRejection", restore);
    };
    const closeRenderer = async (): Promise<void> => {
      root.unmount();
      renderer.destroy();
      await renderer.closed;
    };
    const finish = (result: ConfiguratorResult): void => {
      if (settled) return;
      settled = true;
      detach();
      void closeRenderer().then(
        () => resolve(result),
        (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
      );
    };
    const cancel = (error: Error): void => {
      if (settled) return;
      settled = true;
      detach();
      void closeRenderer().then(
        () => reject(error),
        (closeError: unknown) =>
          reject(closeError instanceof Error ? closeError : new Error(String(closeError))),
      );
    };

    process.once("uncaughtException", restore);
    process.once("unhandledRejection", restore);
    try {
      resolveConfiguratorSelection({
        preset: isPreset(options.preset) ? options.preset : undefined,
        selected: options.features,
        packageManager: isPackageManager(options.packageManager) ? options.packageManager : "pnpm",
        ratings: options.ratings,
        without: options.without,
      });
      root.render(<ConfiguratorApp options={options} onFinish={finish} onCancel={cancel} />);
    } catch (error) {
      restore(error);
    }
  });
}

function ConfiguratorApp({
  options,
  onFinish,
  onCancel,
}: {
  readonly options: ConfiguratorOptions;
  readonly onFinish: (result: ConfiguratorResult) => void;
  readonly onCancel: (error: Error) => void;
}) {
  const { width, height } = useTerminalDimensions();
  const [page, setPage] = useState<"configure" | "review">("configure");
  const [focus, setFocus] = useState<FocusField>("tree");
  const [name, setName] = useState(
    options.command === "merge" ? (options.targetDirectory ?? ".") : (options.name ?? "my-project"),
  );
  const [packageManager, setPackageManager] = useState<PackageManager>(
    isPackageManager(options.packageManager) ? options.packageManager : "pnpm",
  );
  const [packageManagerChanged, setPackageManagerChanged] = useState(false);
  const chosenPresets = (() => {
    if (options.preset === undefined) return [];
    try {
      return [...parsePresetList(options.preset)];
    } catch {
      return [];
    }
  })();
  const [preset, setPreset] = useState<Preset | undefined>(
    chosenPresets.find((name) => ["minimum", "low", "medium", "high", "maximum"].includes(name)) ??
      chosenPresets[0],
  );
  const [selected, setSelected] = useState<OptionalFeatureId[]>(() => {
    if (chosenPresets.length > 0) {
      return [...combinedRequested(chosenPresets, options.features)];
    }
    return [...new Set(options.features)];
  });
  const [ratings, setRatings] = useState<Ratings>({ ...options.ratings });
  const [declined, setDeclined] = useState<SuggestionId[]>([...options.without]);
  const [cursorId, setCursorId] = useState<OptionalFeatureId | "core-typescript" | "core-pm">(
    "core-typescript",
  );
  const [error, setError] = useState<string | undefined>();
  const [warningAccepted, setWarningAccepted] = useState(false);
  const [mergeInspection, setMergeInspection] = useState<MergePackageManagerInspection | undefined>(
    undefined,
  );
  const autoMergePackageManager =
    options.command === "merge" && options.packageManager === undefined && !packageManagerChanged;
  const packageManagerLabel = autoMergePackageManager
    ? mergeInspection === undefined
      ? "auto"
      : mergePackageManagerLabel(mergeInspection)
    : packageManager;

  useEffect(() => {
    if (options.command !== "merge") return;
    const directory = name.trim();
    if (directory.length === 0) {
      setMergeInspection({ status: "none" });
      return;
    }
    let cancelled = false;
    setMergeInspection(undefined);
    void inspectMergePackageManager(directory).then((inspection) => {
      if (!cancelled) setMergeInspection(inspection);
    });
    return () => {
      cancelled = true;
    };
  }, [name, options.command]);

  const treeRatings = preset === undefined ? ratings : emptyRatings;
  const tree = useMemo(
    () => catalogTree(selected, packageManager, treeRatings, declined, packageManagerLabel),
    [selected, packageManager, packageManagerLabel, treeRatings, declined],
  );
  const details = featureDetails(
    cursorId,
    [...selected, ...suggestedFeatures(treeRatings, declined)],
    packageManager,
    packageManagerLabel,
  );
  const selection = resolveConfiguratorSelection({
    preset,
    selected,
    packageManager,
    ratings: treeRatings,
    without: declined,
  });
  const warnings = selectionWarnings(selection);
  const treeHeight = Math.max(4, height - 10);
  const detailsWidth = Math.max(22, Math.floor(width * 0.34));

  const applyPreset = (next: Preset | undefined): void => {
    setPreset(next);
    if (next !== undefined) {
      setSelected([...presetSelection(next, packageManager).requested]);
      setRatings({});
    }
  };

  const submit = (): void => {
    const projectName = name.trim();
    if (options.command === "create" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectName)) {
      setError(
        `Invalid project name "${projectName}". Use lowercase letters, numbers, and hyphens.`,
      );
      setPage("configure");
      setFocus("name");
      return;
    }
    if (options.command === "merge" && projectName.length === 0) {
      setError("Project directory is required.");
      setPage("configure");
      setFocus("name");
      return;
    }
    if (autoMergePackageManager && mergeInspection === undefined) {
      setError("Wait for package manager detection to finish.");
      setPage("configure");
      setFocus("package-manager");
      return;
    }
    if (autoMergePackageManager && mergeInspection?.status === "ambiguous") {
      setError(`Both ${mergeInspection.sources.join(" and ")} are present. Choose pnpm or bun.`);
      setPage("configure");
      setFocus("package-manager");
      return;
    }
    if (warnings.length > 0 && !warningAccepted) {
      setError(warnings.map(({ message }) => message).join(" "));
      return;
    }
    const resolved =
      warnings.length === 0
        ? selection
        : omitFeatures(
            selection,
            warnings.flatMap(({ omitted }) => omitted),
          );
    onFinish({
      targetDirectory: projectName,
      selection: resolved,
      ratings: preset === undefined ? ratings : {},
      declined,
      packageManagerExplicit: options.packageManager !== undefined || packageManagerChanged,
    });
  };

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      onCancel(new Error("Generation cancelled."));
      return;
    }
    if (key.name === "escape") {
      if (page === "review") {
        setPage("configure");
        setError(undefined);
        return;
      }
      onCancel(new Error("Generation cancelled."));
      return;
    }
    if (page === "review") {
      if (key.name === "return") {
        if (warnings.length > 0 && !warningAccepted) {
          setWarningAccepted(true);
          setError(undefined);
          return;
        }
        submit();
      }
      if (key.name === "y" && warnings.length > 0) {
        setWarningAccepted(true);
        setError(undefined);
      }
      return;
    }
    if (key.name === "tab") {
      const index = focusOrder.indexOf(focus);
      const next = key.shift
        ? (index - 1 + focusOrder.length) % focusOrder.length
        : (index + 1) % focusOrder.length;
      setFocus(focusOrder[next] ?? "tree");
      return;
    }
    if (key.name === "return") {
      setPage("review");
      setError(undefined);
      return;
    }
    if (focus === "name") {
      if (key.name === "backspace") {
        setName((current) => current.slice(0, -1));
        return;
      }
      const typed = typedCharacter(key);
      if (typed !== undefined) {
        setName((current) => current + typed);
      }
      return;
    }
    if (focus !== "tree" && (key.name === "left" || key.name === "right")) {
      const direction = key.name === "right" ? 1 : -1;
      if (focus === "package-manager") {
        setPackageManagerChanged(true);
        setPackageManager((current) => cycleValue(packageManagers, current, direction));
      } else if (focus === "preset") {
        applyPreset(cyclePreset(preset, direction));
      } else if (preset === undefined && ratingNames.includes(focus as RatingName)) {
        const rating = focus as RatingName;
        setRatings((current) => {
          const next = { ...current, [rating]: cycleRating(current[rating], direction) };
          if (next[rating] === undefined) delete next[rating];
          return next;
        });
      }
    }
  });

  usePaste((event) => {
    if (focus !== "name" || page !== "configure") return;
    const pasted = new TextDecoder().decode(event.bytes).replace(/[\r\n]/g, "");
    if (pasted.length > 0) setName((current) => current + pasted);
  });

  if (page === "review") {
    return (
      <box flexDirection="column" width={width} height={height} padding={1}>
        <text>
          <b>{options.command === "create" ? "Review and create" : "Review and merge"}</b>
        </text>
        <text>
          Enter {warnings.length > 0 && !warningAccepted ? "accept warning" : options.command} Esc
          back Ctrl+C cancel
        </text>
        <text> </text>
        <text>
          {options.command === "merge" ? "Directory" : "Project"}: {name}
        </text>
        <text>Package manager: {packageManagerLabel}</text>
        <text>Preset: {preset ?? "individual features"}</text>
        <text>
          Features:{" "}
          {selection.features.length === 0
            ? "core only"
            : selection.features
                .map((feature) =>
                  feature === "typescript-node-pnpm" || feature === "typescript-node-bun"
                    ? packageManagerLabel
                    : feature,
                )
                .join(", ")}
        </text>
        <text>
          Ratings:{" "}
          {ratingNames.map((rating) => `${rating} ${formatRating(ratings[rating])}`).join("  ")}
        </text>
        {warnings.map((warning) => (
          <text key={warning.id} fg="#F59E0B">
            Warning: {warning.message}
          </text>
        ))}
        {error !== undefined && <text fg="#EF4444">{error}</text>}
        <text>The project will be generated, dependencies installed, and check run.</text>
      </box>
    );
  }

  return (
    <box flexDirection="column" width={width} height={height}>
      <text>
        <b>
          {options.command === "create"
            ? "Create better agent stack"
            : "Merge agent stack features"}
        </b>
        {`  ${width}x${height}`}
      </text>
      <box flexDirection="row">
        <text fg={focus === "name" ? "#7C3AED" : "#FFFFFF"}>
          {focus === "name" ? ">" : " "} {options.command === "merge" ? "Directory" : "Name"}:{" "}
          {name}
        </text>
        <text> </text>
        <text fg={focus === "package-manager" ? "#7C3AED" : "#FFFFFF"}>
          {focus === "package-manager" ? ">" : " "} PM: {packageManagerLabel}
        </text>
        <text> </text>
        <text fg={focus === "preset" ? "#7C3AED" : "#FFFFFF"}>
          {focus === "preset" ? ">" : " "} Preset: {preset ?? "individual"}
        </text>
      </box>
      <box flexDirection="row">
        {ratingNames.map((rating) => (
          <text key={rating} fg={focus === rating ? "#7C3AED" : "#FFFFFF"}>
            {focus === rating ? ">" : " "}
            {rating}:{formatRating(ratings[rating])}{" "}
          </text>
        ))}
      </box>
      <text>↑↓ move ←→ branch space toggle tab fields enter review esc/^C cancel</text>
      {preset !== undefined && (
        <text>
          Ratings are inactive while a preset is selected. Choose individual features to rate.
        </text>
      )}
      {error !== undefined && <text fg="#EF4444">{error}</text>}
      <box flexDirection="row" flexGrow={1}>
        <box flexDirection="column" flexGrow={1} border borderStyle="single" title="Features">
          <ScrollView height={treeHeight} contentHeight={tree.length + 8} showScrollbar>
            <TreeSelect
              nodes={tree}
              focused={focus === "tree"}
              expandedByDefault
              height={treeHeight}
              width={Math.max(16, width - detailsWidth - 4)}
              onToggle={(value) => {
                if (value === "core-typescript" || value === "core-pm") return;
                setPreset(undefined);
                const next = toggleConfiguratorChoice({
                  selected,
                  declined,
                  ratings: treeRatings,
                  id: value,
                });
                setSelected(next.selected);
                setDeclined(next.declined);
              }}
              onCursor={(value) => setCursorId(value)}
            />
          </ScrollView>
        </box>
        <box
          flexDirection="column"
          width={detailsWidth}
          border
          borderStyle="single"
          title="Details"
        >
          {details.map((line) => (
            <text key={line}>{line}</text>
          ))}
        </box>
      </box>
      <text>
        Selected: {selection.features.length} Dependencies update live Locked rows show why they
        stay on
      </text>
    </box>
  );
}

function typedCharacter(key: {
  readonly name: string;
  readonly sequence: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
}): string | undefined {
  if (key.ctrl || key.meta) return undefined;
  if (key.sequence.length === 1 && key.sequence >= " " && key.sequence !== "\x7f") {
    return key.sequence;
  }
  if (key.name.length === 1) return key.name;
  return undefined;
}
