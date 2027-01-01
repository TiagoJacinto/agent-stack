/* @jsxImportSource @opentui/react */
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect, useMemo, useState } from "react";

import {
  combinedPresetSelection,
  combinedRequested,
  createFeatureSelection,
  featureCatalog,
  includePresets,
  isStrictnessLevel,
  parsePresetList,
  presetFeatures,
  strictnessLevels,
  type FeatureSelection,
  type IncludePreset,
  type StrictnessLevel,
} from "./catalog.js";
import {
  catalogTree,
  cycleRating,
  isPackageManager,
  ratingNames,
  suggestedFeatures,
  toggleConfiguratorChoice,
  type OptionalFeatureId,
  type PackageManager,
  type Ratings,
} from "./configurator-model.js";
import { featureBlurbs, includeCopy, ratingCopy, strictnessCopy } from "./feature-copy.js";
import { RadioGroup } from "./opentui/radio-group.js";
import { ScrollView } from "./opentui/scroll-view.js";
import { StatusMessage } from "./opentui/status-message.js";
import { TextInput } from "./opentui/text-input.js";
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
  readonly runWork?: (
    result: ConfiguratorResult,
    progress: (update: ProgressUpdate) => void,
  ) => Promise<void>;
}

export interface ConfiguratorResult {
  readonly targetDirectory: string;
  readonly selection: FeatureSelection;
  readonly ratings: Ratings;
  readonly declined: readonly SuggestionId[];
  readonly packageManagerExplicit: boolean;
}

export interface ProgressUpdate {
  readonly files?: "pending" | "running" | "done" | "failed";
  readonly install?: "pending" | "running" | "done" | "failed";
  readonly check?: "pending" | "running" | "done" | "failed" | "skipped";
  readonly detail?: string;
  readonly elapsed?: string;
}

type Page = "configure" | "review" | "progress" | "failure";
type FocusField = "name" | "manager" | "strictness" | "include" | "ratings" | "tree";

function featureLabel(id: string): string {
  return featureCatalog.find((feature) => feature.id === id)?.label ?? id;
}

const includeLabels: Readonly<Record<IncludePreset, string>> = {
  "web-app": "Web app",
  "control-plane": "Control plane",
  "ui-kit": "UI kit",
  "browser-tests": "Browser tests",
};

const focusOrder: readonly FocusField[] = [
  "name",
  "manager",
  "strictness",
  "include",
  "ratings",
  "tree",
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
      root.render(<ConfiguratorApp options={options} onFinish={finish} onCancel={cancel} />);
    } catch (error) {
      restore(error);
    }
  });
}

function folderProblem(name: string, command: "create" | "merge"): string | undefined {
  if (command !== "create") return undefined;
  const directory = resolve(name);
  if (!existsSync(directory)) return undefined;
  try {
    return readdirSync(directory).length > 0
      ? `Target directory is not empty:\n${directory}`
      : undefined;
  } catch {
    return `Target directory is not empty:\n${directory}`;
  }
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
  const initialPresets = (() => {
    if (options.preset === undefined) return [] as const;
    try {
      return parsePresetList(options.preset);
    } catch {
      return [] as const;
    }
  })();
  const [page, setPage] = useState<Page>("configure");
  const [focus, setFocus] = useState<FocusField>(
    options.command === "merge" ? "tree" : "strictness",
  );
  const [name, setName] = useState(
    options.command === "merge" ? (options.targetDirectory ?? ".") : (options.name ?? "my-project"),
  );
  const [packageManager, setPackageManager] = useState<PackageManager>(
    isPackageManager(options.packageManager) ? options.packageManager : "pnpm",
  );
  const [packageManagerChanged, setPackageManagerChanged] = useState(false);
  const [strictness, setStrictness] = useState<StrictnessLevel | undefined>(
    initialPresets.find(isStrictnessLevel),
  );
  const [includes, setIncludes] = useState<IncludePreset[]>(
    initialPresets.filter((preset): preset is IncludePreset =>
      (includePresets as readonly string[]).includes(preset),
    ),
  );
  const [includeCursor, setIncludeCursor] = useState(0);
  const [ratingCursor, setRatingCursor] = useState(0);
  const [removed, setRemoved] = useState<OptionalFeatureId[]>(
    options.without.filter(
      (id): id is OptionalFeatureId => typeof id === "string" && !id.includes(" "),
    ),
  );
  const [selected, setSelected] = useState<OptionalFeatureId[]>(() => [
    ...combinedRequested(
      initialPresets,
      options.features,
      options.without.filter(
        (id): id is OptionalFeatureId => typeof id === "string" && !id.includes(" "),
      ),
    ),
  ]);
  const [ratings, setRatings] = useState<Ratings>({ ...options.ratings });
  const [declined, setDeclined] = useState<SuggestionId[]>([...options.without]);
  const [cursorId, setCursorId] = useState<OptionalFeatureId | undefined>();
  const [cursorIndex, setCursorIndex] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | undefined>();
  const [changed, setChanged] = useState(false);
  const [escapeArmed, setEscapeArmed] = useState(false);
  const [progress, setProgress] = useState<ProgressUpdate>({
    files: "pending",
    install: "pending",
    check: "pending",
  });
  const [failure, setFailure] = useState<string | undefined>();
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
      if (cancelled) return;
      setMergeInspection(inspection);
      if (inspection.status === "detected" && !packageManagerChanged) {
        setPackageManager(inspection.packageManager);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [name, options.command, packageManagerChanged]);

  const chosenPresets = [...(strictness === undefined ? [] : [strictness]), ...includes];
  const origins = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const preset of chosenPresets) {
      for (const feature of presetFeatures(preset)) {
        labels[feature] = preset[0]?.toUpperCase() + preset.slice(1).replace("-", " ");
        if (preset === "control-plane") labels[feature] = "Control plane";
        if (preset === "web-app") labels[feature] = "Web app";
        if (preset === "ui-kit") labels[feature] = "UI kit";
        if (preset === "browser-tests") labels[feature] = "Browser tests";
        if (isStrictnessLevel(preset)) {
          labels[feature] = preset[0]?.toUpperCase() + preset.slice(1);
        }
      }
    }
    for (const feature of removed) labels[feature] = "removed";
    return labels;
  }, [chosenPresets, removed]);

  const tree = useMemo(
    () => catalogTree(selected, packageManager, ratings, declined, packageManagerLabel, origins),
    [selected, packageManager, ratings, declined, packageManagerLabel, origins],
  );
  const selection = resolveScreenSelection({
    presets: chosenPresets,
    selected,
    removed,
    packageManager,
    ratings,
    without: declined,
  });
  const folderError = folderProblem(name.trim() || "my-project", options.command);
  const treeHeight = Math.max(4, height - 10);
  const detailsWidth = Math.max(22, Math.floor(width * 0.34));
  const chosenCount = selection.features.filter((feature) =>
    tree.some(function contains(node): boolean {
      return node.value === feature || (node.children ?? []).some(contains);
    }),
  ).length;
  const visibleRows = flattenVisible(tree, expanded);
  const hiddenAbove = Math.max(0, cursorIndex - treeHeight + 1);
  const hiddenBelow = Math.max(0, visibleRows.length - hiddenAbove - treeHeight);
  const scrollTop = Math.max(0, cursorIndex - treeHeight + 1);

  const details = detailsFor({
    focus,
    cursorId,
    strictness,
    includes,
    includeCursor,
    ratings,
    ratingCursor,
    selected,
    removed,
    selection,
  });

  const markChanged = (): void => {
    setChanged(true);
    setEscapeArmed(false);
  };

  const applyStrictness = (next: StrictnessLevel | undefined): void => {
    setStrictness(next);
    const presets = [...(next === undefined ? [] : [next]), ...includes];
    setSelected([...combinedRequested(presets, options.features)]);
    setRemoved([]);
    markChanged();
  };

  const toggleInclude = (preset: IncludePreset): void => {
    const next = includes.includes(preset)
      ? includes.filter((item) => item !== preset)
      : [...includes, preset];
    setIncludes(next);
    const presets = [...(strictness === undefined ? [] : [strictness]), ...next];
    setSelected([...combinedRequested(presets, options.features)]);
    setRemoved([]);
    markChanged();
  };

  const result = (): ConfiguratorResult => ({
    targetDirectory: name.trim(),
    selection,
    ratings,
    declined,
    packageManagerExplicit: options.packageManager !== undefined || packageManagerChanged,
  });

  const startWork = async (): Promise<void> => {
    if (options.runWork === undefined) {
      onFinish(result());
      return;
    }
    setPage("progress");
    try {
      await options.runWork(result(), (update) =>
        setProgress((current) => ({ ...current, ...update })),
      );
      onFinish(result());
    } catch (workError) {
      const error = workError instanceof Error ? workError : new Error(String(workError));
      if (options.command === "merge") {
        onCancel(error);
        return;
      }
      setFailure(error.message);
      setPage("failure");
    }
  };

  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      onCancel(new Error("Generation cancelled."));
      return;
    }
    if (page === "failure") return;
    if (page === "progress") return;
    if (key.name === "escape") {
      if (page === "review") {
        setPage("configure");
        setError(undefined);
        return;
      }
      if (changed && !escapeArmed) {
        setEscapeArmed(true);
        setError("Esc again to discard your choices.");
        return;
      }
      onCancel(new Error("Generation cancelled."));
      return;
    }
    if (page === "review") {
      if (key.name === "return") void startWork();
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
      if (folderError !== undefined) {
        setError(folderError);
        return;
      }
      if (autoMergePackageManager && mergeInspection?.status === "ambiguous") {
        setError("Choose pnpm or bun");
        return;
      }
      setPage("review");
      setError(undefined);
      return;
    }
    if (key.name === "down" || key.name === "up") {
      if (focus !== "tree") {
        const index = focusOrder.indexOf(focus);
        const delta = key.name === "down" ? 1 : -1;
        const next = Math.max(0, Math.min(focusOrder.length - 1, index + delta));
        setFocus(focusOrder[next] ?? "tree");
        return;
      }
    }
    if (focus === "strictness" && (key.name === "left" || key.name === "right")) {
      const values: readonly (StrictnessLevel | undefined)[] = [undefined, ...strictnessLevels];
      const index = values.indexOf(strictness);
      const delta = key.name === "right" ? 1 : -1;
      applyStrictness(values[(index + delta + values.length) % values.length]);
      return;
    }
    if (focus === "include") {
      if (key.name === "left") setIncludeCursor((current) => Math.max(0, current - 1));
      if (key.name === "right") {
        setIncludeCursor((current) => Math.min(includePresets.length - 1, current + 1));
      }
      if (key.name === " " || key.name === "space") {
        const preset = includePresets[includeCursor];
        if (preset !== undefined) toggleInclude(preset);
      }
      return;
    }
    if (focus === "manager" && (key.name === "left" || key.name === "right")) {
      setPackageManagerChanged(true);
      setPackageManager((current) => (current === "pnpm" ? "bun" : "pnpm"));
      markChanged();
      return;
    }
    if (focus === "ratings") {
      if (key.name === "left") setRatingCursor((current) => Math.max(0, current - 1));
      if (key.name === "right")
        setRatingCursor((current) => Math.min(ratingNames.length - 1, current + 1));
      if (key.name === " " || key.name === "space" || key.name === "up" || key.name === "down") {
        const rating = ratingNames[ratingCursor];
        if (rating === undefined) return;
        setRatings((current) => {
          const next = {
            ...current,
            [rating]: cycleRating(current[rating], key.name === "down" ? -1 : 1),
          };
          if (next[rating] === undefined) delete next[rating];
          return next;
        });
        markChanged();
      }
    }
  });

  usePaste((event) => {
    if (focus !== "name" || page !== "configure") return;
    const pasted = new TextDecoder().decode(event.bytes).replace(/[\r\n]/g, "");
    if (pasted.length > 0) {
      setName((current) => current + pasted);
      markChanged();
    }
  });

  if (page === "progress" || page === "failure") {
    return (
      <box flexDirection="column" width={width} height={height} padding={1}>
        <text>
          <b>
            {page === "failure" ? `${name} was created, but installing failed` : `Creating ${name}`}
          </b>
        </text>
        <text> </text>
        <StatusMessage
          variant={
            progress.files === "done"
              ? "success"
              : progress.files === "failed"
                ? "error"
                : progress.files === "running"
                  ? "loading"
                  : "pending"
          }
        >
          Files created{progress.files === "done" ? ` in ${resolve(name)}` : ""}
        </StatusMessage>
        <StatusMessage
          variant={
            progress.install === "done"
              ? "success"
              : progress.install === "failed"
                ? "error"
                : progress.install === "running"
                  ? "loading"
                  : "pending"
          }
        >
          Installing with {packageManager}
          {progress.install === "running" && progress.elapsed !== undefined
            ? `   ${progress.elapsed}`
            : ""}
        </StatusMessage>
        {progress.detail !== undefined && <text> {progress.detail}</text>}
        <StatusMessage
          variant={
            progress.check === "done"
              ? "success"
              : progress.check === "failed"
                ? "error"
                : progress.check === "running"
                  ? "loading"
                  : "pending"
          }
        >
          Running checks{progress.check === "skipped" ? " (not run)" : ""}
        </StatusMessage>
        {failure !== undefined && <text>{failure}</text>}
        {page === "progress" && <text>ctrl+c stop (keeps the files)</text>}
      </box>
    );
  }

  if (page === "review") {
    const fromPreset = chosenPresets.flatMap((preset) =>
      presetFeatures(preset)
        .filter((feature) => selection.features.includes(feature) && !removed.includes(feature))
        .map((feature) => (featureBlurbs[feature] === undefined ? feature : feature)),
    );
    return (
      <box flexDirection="column" width={width} height={height} padding={1}>
        <text>
          <b>{options.command === "merge" ? "Review and merge" : "Review"}</b>
        </text>
        <text> </text>
        <text>
          {" "}
          Folder {resolve(name)}
          {options.command === "create" ? " (new)" : ""}
        </text>
        <text> Package manager: {packageManagerLabel}</text>
        <text>
          {" "}
          Strictness{" "}
          {strictness === undefined ? "None" : strictness[0]?.toUpperCase() + strictness.slice(1)}
        </text>
        <text>
          Include{" "}
          {includes.length === 0
            ? "none"
            : includes.map((preset) => includeLabels[preset]).join(", ")}
          {removed.length > 0
            ? `, without ${removed.map((feature) => featureLabel(feature)).join(", ")}`
            : ""}
        </text>
        <text> </text>
        {chosenPresets.map((preset) => (
          <text key={preset}>
            From{" "}
            {isStrictnessLevel(preset)
              ? preset[0]?.toUpperCase() + preset.slice(1)
              : includeLabels[preset]}{" "}
            {presetFeatures(preset)
              .filter((feature) => !removed.includes(feature))
              .map((feature) => featureLabel(feature))
              .join(", ")}
          </text>
        ))}
        <text>
          Added as needed{" "}
          {selection.features
            .filter(
              (feature) =>
                feature !== "typescript-node-pnpm" &&
                feature !== "typescript-node-bun" &&
                feature !== "obvious-scripts" &&
                !selection.requested.includes(feature as OptionalFeatureId),
            )
            .map((feature) => featureLabel(feature))
            .join(", ") || "none"}
        </text>
        <text> </text>
        <text>Next: create the files, install with {packageManager}, run the checks.</text>
        <text>enter create esc back (keeps your choices) ctrl+c quit</text>
        {fromPreset.length === 0 ? null : null}
      </box>
    );
  }

  return (
    <box flexDirection="column" width={width} height={height}>
      <text>
        <b> {options.command === "create" ? "New project" : "Merge agent stack"}</b>
      </text>
      <box flexDirection="row">
        <text> Name </text>
        <TextInput
          value={name}
          focused={focus === "name"}
          width={24}
          onChange={(value) => {
            setName(value);
            markChanged();
          }}
        />
      </box>
      <box flexDirection="row">
        <text> Manager {autoMergePackageManager ? packageManagerLabel : ""}</text>
        <RadioGroup
          options={[
            { value: "pnpm", label: "pnpm" },
            { value: "bun", label: "Bun" },
          ]}
          value={packageManager}
          focused={focus === "manager"}
          onChange={(value) => {
            if (value !== "pnpm" && value !== "bun") return;
            setPackageManager(value);
            setPackageManagerChanged(true);
            markChanged();
          }}
        />
      </box>
      <box flexDirection="row">
        <text>{focus === "strictness" ? "›" : " "} Strictness </text>
        <RadioGroup
          options={[
            { value: "none", label: "None" },
            ...strictnessLevels.map((level) => ({
              value: level,
              label: level[0]?.toUpperCase() + level.slice(1),
            })),
          ]}
          value={strictness ?? "none"}
          focused={focus === "strictness"}
          onChange={(value) =>
            applyStrictness(value === "none" ? undefined : (value as StrictnessLevel))
          }
        />
      </box>
      <box flexDirection="row">
        <text>{focus === "include" ? "›" : " "} Include </text>
        {includePresets.map((preset, index) => (
          <text key={preset}>
            {includes.includes(preset) ? "[✓]" : "[ ]"} {includeLabels[preset]}
            {focus === "include" && includeCursor === index ? "‹" : " "}
          </text>
        ))}
      </box>
      <box flexDirection="row">
        <text>{focus === "ratings" ? "›" : " "} Ratings </text>
        {ratingNames.map((rating, index) => (
          <text key={rating}>
            {rating} {ratings[rating] === undefined ? "–" : String(ratings[rating])}
            {focus === "ratings" && ratingCursor === index ? "‹" : "   "}
          </text>
        ))}
      </box>
      {folderError !== undefined && <text>{folderError}</text>}
      {error !== undefined && <text>{error}</text>}
      <box flexDirection="row" flexGrow={1}>
        <box
          flexDirection="column"
          flexGrow={1}
          border
          borderStyle="single"
          title={`Features (${chosenCount} of ${visibleRows.length} chosen)`}
        >
          <ScrollView
            height={treeHeight}
            contentHeight={visibleRows.length}
            scrollTop={scrollTop}
            showScrollbar
          >
            <TreeSelect
              nodes={tree}
              focused={focus === "tree"}
              expandedByDefault
              windowed={false}
              cursor={cursorIndex}
              expanded={expanded}
              height={treeHeight}
              width={Math.max(16, width - detailsWidth - 4)}
              onExpanded={setExpanded}
              onCursorIndex={setCursorIndex}
              onToggle={(value) => {
                if (typeof value !== "string") return;
                const next = toggleConfiguratorChoice({
                  selected,
                  declined,
                  ratings,
                  id: value as OptionalFeatureId,
                });
                setSelected(next.selected);
                setDeclined(next.declined);
                if (selected.includes(value as OptionalFeatureId)) {
                  setRemoved((current) => [...new Set([...current, value as OptionalFeatureId])]);
                } else {
                  setRemoved((current) => current.filter((feature) => feature !== value));
                }
                markChanged();
              }}
              onCursor={(value) => {
                if (typeof value === "string") setCursorId(value as OptionalFeatureId);
              }}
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
          {details.lines.map((line) => (
            <text key={line}>{line}</text>
          ))}
        </box>
      </box>
      <text>
        {hiddenAbove > 0 ? `↑ ${hiddenAbove} more   ` : ""}
        {hiddenBelow > 0 ? `↓ ${hiddenBelow} more features` : ""}
      </text>
      <text>←→ change ↑↓ move space select enter review ctrl+c quit</text>
    </box>
  );
}

function flattenVisible(
  nodes: ReturnType<typeof catalogTree>,
  expanded: Set<string>,
  pathPrefix = "",
): unknown[] {
  const rows: unknown[] = [];
  nodes.forEach((node, index) => {
    const path = `${pathPrefix}/${index}`;
    rows.push(node);
    const children = node.children ?? [];
    const isExpanded = expanded.has(path) || !expanded.has(`${path}:collapsed`);
    if (children.length > 0 && isExpanded) {
      rows.push(...flattenVisible(children, expanded, path));
    }
  });
  return rows;
}

function resolveScreenSelection(options: {
  readonly presets: readonly (StrictnessLevel | IncludePreset)[];
  readonly selected: readonly OptionalFeatureId[];
  readonly removed: readonly OptionalFeatureId[];
  readonly packageManager: PackageManager;
  readonly ratings: Ratings;
  readonly without: readonly SuggestionId[];
}): FeatureSelection {
  const extra = [
    ...options.selected,
    ...suggestedFeatures(options.ratings, options.without),
  ].filter((feature) => !options.removed.includes(feature));
  if (options.presets.length > 0) {
    return combinedPresetSelection(options.presets, options.packageManager, extra, options.removed);
  }
  const selection = createFeatureSelection(extra, options.packageManager);
  return options.removed.length === 0 ? selection : { ...selection, omitted: options.removed };
}

function detailsFor(options: {
  readonly focus: FocusField;
  readonly cursorId: OptionalFeatureId | undefined;
  readonly strictness: StrictnessLevel | undefined;
  readonly includes: readonly IncludePreset[];
  readonly includeCursor: number;
  readonly ratings: Ratings;
  readonly ratingCursor: number;
  readonly selected: readonly OptionalFeatureId[];
  readonly removed: readonly OptionalFeatureId[];
  readonly selection: FeatureSelection;
}): { title: string; lines: readonly string[] } {
  if (options.focus === "strictness") {
    const copy = strictnessCopy[options.strictness ?? "none"];
    return { title: copy.title, lines: copy.lines };
  }
  if (options.focus === "include") {
    const preset = includePresets[options.includeCursor] ?? "web-app";
    return includeCopy[preset];
  }
  if (options.focus === "ratings") {
    const rating = ratingNames[options.ratingCursor] ?? "danger";
    return { title: rating, lines: [ratingCopy[rating]] };
  }
  const id = options.cursorId;
  if (id === undefined)
    return { title: "Details", lines: ["Select a feature to see what it does."] };
  const removed = options.removed.includes(id);
  return {
    title: featureCatalog.find((feature) => feature.id === id)?.label ?? "Details",
    lines: [
      featureBlurbs[id],
      "",
      removed
        ? "You removed it; press space to add it back."
        : options.selection.features.includes(id)
          ? "This feature is selected."
          : "Press space to add it.",
    ],
  };
}
