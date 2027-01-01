/* @jsxImportSource @opentui/react */
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useMemo, useState } from "react";

import {
  omitFeatures,
  presetSelection,
  selectionWarnings,
  type FeatureSelection,
} from "./catalog.js";
import {
  catalogTree,
  cyclePreset,
  cycleRating,
  cycleValue,
  featureDetails,
  formatRating,
  isPackageManager,
  isPreset,
  packageManagers,
  ratingNames,
  resolveConfiguratorSelection,
  toggleRequested,
  type OptionalFeatureId,
  type PackageManager,
  type Preset,
  type RatingName,
  type Ratings,
} from "./configurator-model.js";
import { ScrollView } from "./opentui/scroll-view.js";
import { TreeSelect } from "./opentui/tree-select.js";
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
}

type FocusField = "tree" | "name" | "package-manager" | "preset" | RatingName;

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
    const finish = (result: ConfiguratorResult): void => {
      if (settled) return;
      settled = true;
      root.unmount();
      renderer.destroy();
      resolve(result);
    };
    const cancel = (error: Error): void => {
      if (settled) return;
      settled = true;
      root.unmount();
      renderer.destroy();
      reject(error);
    };

    root.render(<ConfiguratorApp options={options} onFinish={finish} onCancel={cancel} />);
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
  const [preset, setPreset] = useState<Preset | undefined>(
    isPreset(options.preset) ? options.preset : undefined,
  );
  const [selected, setSelected] = useState<OptionalFeatureId[]>(() => {
    if (isPreset(options.preset)) {
      return [
        ...presetSelection(
          options.preset,
          isPackageManager(options.packageManager) ? options.packageManager : "pnpm",
        ).requested,
      ];
    }
    return [...new Set(options.features)];
  });
  const [ratings, setRatings] = useState<Ratings>({ ...options.ratings });
  const [cursorId, setCursorId] = useState<OptionalFeatureId | "core-typescript" | "core-pm">(
    "core-typescript",
  );
  const [error, setError] = useState<string | undefined>();
  const [warningAccepted, setWarningAccepted] = useState(false);

  const tree = useMemo(() => catalogTree(selected, packageManager), [selected, packageManager]);
  const details = featureDetails(cursorId, selected, packageManager);
  const selection = resolveConfiguratorSelection({
    preset,
    selected,
    packageManager,
    ratings,
    without: options.without,
  });
  const warnings = selectionWarnings(selection);
  const treeHeight = Math.max(4, height - 10);
  const detailsWidth = Math.max(22, Math.floor(width * 0.34));

  const applyPreset = (next: Preset | undefined): void => {
    setPreset(next);
    if (next !== undefined) {
      setSelected([...presetSelection(next, packageManager).requested]);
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
      ratings,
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
      if (key.name.length === 1 && !key.ctrl && !key.meta) {
        setName((current) => current + key.name);
      }
      return;
    }
    if (focus !== "tree" && (key.name === "left" || key.name === "right")) {
      const direction = key.name === "right" ? 1 : -1;
      if (focus === "package-manager") {
        setPackageManager((current) => cycleValue(packageManagers, current, direction));
      } else if (focus === "preset") {
        applyPreset(cyclePreset(preset, direction));
      } else if (ratingNames.includes(focus as RatingName)) {
        const rating = focus as RatingName;
        setRatings((current) => ({
          ...current,
          [rating]: cycleRating(current[rating], direction),
        }));
      }
    }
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
        <text>Package manager: {packageManager}</text>
        <text>Preset: {preset ?? "individual features"}</text>
        <text>
          Features: {selection.features.length === 0 ? "core only" : selection.features.join(", ")}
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
          {focus === "package-manager" ? ">" : " "} PM: {packageManager}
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
      {error !== undefined && <text fg="#EF4444">{error}</text>}
      <box flexDirection="row" flexGrow={1}>
        <box flexDirection="column" flexGrow={1} border borderStyle="single" title="Features">
          <ScrollView height={treeHeight} contentHeight={tree.length + 8} showScrollbar>
            <TreeSelect
              nodes={tree}
              focused={focus === "tree"}
              expandedByDefault
              height={treeHeight}
              onToggle={(value) => {
                if (value === "core-typescript" || value === "core-pm") return;
                setPreset(undefined);
                setSelected((current) => toggleRequested(current, value));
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
        Selected: {selected.length} Dependencies update live Locked rows show why they stay on
      </text>
    </box>
  );
}
