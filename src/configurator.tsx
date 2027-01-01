/* @jsxImportSource @opentui/react */
import { createCliRenderer } from "@opentui/core";
import { createRoot, useKeyboard, useTerminalDimensions } from "@opentui/react";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect, useMemo, useState } from "react";

import {
  capabilityGraph,
  resolveCapabilities,
  selectionWarnings,
  omitFeatures,
  resolveFeatures,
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
import { flattenTree, TreeSelect } from "./opentui/tree-select.js";
import {
  inspectMergePackageManager,
  mergePackageManagerLabel,
  type MergePackageManagerInspection,
} from "./generator.js";
import { suggestions, isInstruction, type SuggestionId } from "./ratings.js";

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
    signal: AbortSignal,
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
  const [nameCursor, setNameCursor] = useState(name.length);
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
  const [excluded, setExcluded] = useState<OptionalFeatureId[]>(
    options.without.filter((id): id is OptionalFeatureId => !isInstruction(id)),
  );
  const [individual, setIndividual] = useState(options.features);
  const [ratings, setRatings] = useState<Ratings>({ ...options.ratings });
  const [declined, setDeclined] = useState<SuggestionId[]>([...options.without]);
  const [position, setCursorIndex] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | undefined>();
  const [changed, setChanged] = useState(false);
  const [escapeArmed, setEscapeArmed] = useState(false);
  const [progress, setProgress] = useState<ProgressUpdate>({
    files: "pending",
    install: "pending",
    check: "pending",
  });
  const [controller] = useState(() => new AbortController());
  const [reviewOffset, setReviewOffset] = useState(0);
  const [detailOffset, setDetailOffset] = useState(0);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (page !== "progress") return;
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [page]);
  const elapsed = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  const [failureOffset, setFailureOffset] = useState(0);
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
  const selected = combinedRequested(chosenPresets, individual, excluded);
  const rated = suggestedFeatures(ratings, declined).filter((id) => !excluded.includes(id));
  const requested = [...new Set([...selected, ...rated])];
  const base = chosenPresets.length
    ? combinedPresetSelection(chosenPresets, packageManager, requested, excluded)
    : createFeatureSelection(requested, packageManager);
  const defaultLint =
    requested.includes("ultracite") &&
    !requested.includes("oxlint") &&
    !requested.includes("eslint");
  const features = defaultLint
    ? resolveFeatures([...requested, "oxlint"], packageManager)
    : base.features;
  const removed = excluded.filter(
    (id) =>
      !features.includes(id) &&
      (combinedRequested(chosenPresets).includes(id) ||
        suggestions(ratings).some((item) => item.id === id)),
  );
  const selection = { ...base, features, omitted: removed };
  const warnings = selectionWarnings(selection);
  const dependencies = resolveCapabilities(capabilityGraph, requested).dependencies;
  const neededBy = (id: OptionalFeatureId) => [
    ...(dependencies[id]?.requiredBy ?? []).map(featureLabel),
    ...(id === "oxlint" && defaultLint ? ["Ultracite"] : []),
  ];
  const originOf = (id: OptionalFeatureId) => {
    if (removed.includes(id)) return "removed";
    if (!features.includes(id)) return "";
    const preset = chosenPresets.find((p) => presetFeatures(p).includes(id));
    if (
      id === "vite-react" &&
      preset === "control-plane" &&
      !includes.includes("web-app") &&
      neededBy(id).length > 0
    )
      return "needed";
    if (preset)
      return isStrictnessLevel(preset) ? strictnessCopy[preset].title : includeLabels[preset];
    if (individual.includes(id)) return "you";
    if (rated.includes(id)) return "rating";
    return "needed";
  };
  const origins = Object.fromEntries(featureCatalog.map(({ id }) => [id, originOf(id)]));
  const baseTree = catalogTree(
    defaultLint ? [...requested, "oxlint"] : requested,
    packageManager,
    {},
    [],
    packageManagerLabel,
    origins,
  );
  const lockDependencies = (nodes: typeof baseTree): typeof baseTree =>
    nodes.map((node) => {
      const reasons = node.featureId === undefined ? [] : neededBy(node.featureId);
      return {
        ...node,
        ...(reasons.length ? { locked: true, disabled: true, reason: reasons.join(", ") } : {}),
        children: lockDependencies(node.children ?? []),
      };
    });
  const tree = lockDependencies(baseTree);
  const folderError = folderProblem(name.trim() || "my-project", options.command);
  const notice = error ?? folderError;
  const noticeLines = useMemo(
    () =>
      notice === undefined
        ? []
        : notice
            .replace(/\r\n?/g, "\n")
            .split("\n")
            .flatMap((line) => wrapTerminalLine(line, Math.max(1, width))),
    [notice, width],
  );
  const remainingHeight = Math.max(0, height - 10);
  const minTreeHeight = Math.min(4, remainingHeight);
  const maxNoticeLines = Math.max(0, remainingHeight - minTreeHeight);
  const shownNoticeLines =
    noticeLines.length > maxNoticeLines
      ? maxNoticeLines === 0
        ? []
        : [
            ...noticeLines.slice(0, maxNoticeLines - 1),
            fitLine((noticeLines[maxNoticeLines - 1] ?? "") + "…", Math.max(1, width)),
          ]
      : noticeLines;
  const treeHeight = Math.max(minTreeHeight, remainingHeight - shownNoticeLines.length);
  const detailsWidth = Math.max(22, Math.floor(width * 0.34));
  const detailsInnerWidth = Math.max(1, detailsWidth - 2);
  const chosenCount = selection.features.filter((feature) =>
    tree.some(function contains(node): boolean {
      return node.value === feature || (node.children ?? []).some(contains);
    }),
  ).length;
  const visibleRows = flattenTree(tree, 0, expanded, "", true);
  const cursorIndex = Math.min(position, visibleRows.length - 1);
  const cursorId = visibleRows[cursorIndex]?.node.value as OptionalFeatureId | undefined;
  useEffect(() => {
    setCursorIndex(cursorIndex);
  }, [cursorIndex]);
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
    origin: cursorId ? origins[cursorId] : undefined,
    reason: cursorId ? neededBy(cursorId).join(", ") : "",
    removedPreset:
      cursorId === undefined
        ? undefined
        : chosenPresets.find((preset) => presetFeatures(preset).includes(cursorId)),
    removed,
    selection,
  });

  const detailTitle = details.title === "None" ? "Details · None" : details.title;
  const titleLimit = Math.max(4, detailsWidth - 4);
  const shortTitle =
    detailTitle.length > titleLimit ? detailTitle.slice(0, titleLimit - 1) + "…" : detailTitle;
  const detailText = details.lines.join("\n");
  const detailSourceRows = [
    ...(detailTitle.length > titleLimit ? wrapWords(detailTitle, detailsInnerWidth) : []),
    ...details.lines.flatMap((line) => wrapWords(line, detailsInnerWidth)),
  ];
  const detailHasScroll = detailSourceRows.length > treeHeight;
  const detailViewport = detailHasScroll ? Math.max(1, treeHeight - 1) : Math.max(1, treeHeight);
  const lastDetailOffset = Math.max(0, detailSourceRows.length - detailViewport);
  const detailScroll = Math.min(detailOffset, lastDetailOffset);
  const visibleDetailRows = detailSourceRows.slice(detailScroll, detailScroll + detailViewport);
  useEffect(() => {
    setDetailOffset(0);
  }, [detailTitle, detailText]);
  useEffect(() => {
    setDetailOffset((current) => Math.min(current, lastDetailOffset));
  }, [lastDetailOffset]);

  const markChanged = (): void => {
    setError(undefined);
    setChanged(true);
    setEscapeArmed(false);
  };

  const applyStrictness = (next: StrictnessLevel | undefined): void => {
    setStrictness(next);
    markChanged();
  };

  const toggleInclude = (preset: IncludePreset): void => {
    const next = includes.includes(preset)
      ? includes.filter((item) => item !== preset)
      : [...includes, preset];
    setIncludes(next);
    markChanged();
  };

  const result = (): ConfiguratorResult => ({
    targetDirectory: name.trim(),
    selection: warnings.length
      ? omitFeatures(
          selection,
          warnings.flatMap((w) => w.omitted),
        )
      : selection,
    ratings,
    declined: [...new Set([...declined, ...removed])],
    packageManagerExplicit: options.packageManager !== undefined || packageManagerChanged,
  });

  const startWork = async (): Promise<void> => {
    if (options.runWork === undefined) {
      onFinish(result());
      return;
    }
    setPage("progress");
    try {
      await options.runWork(
        result(),
        (update) => setProgress((current) => ({ ...current, ...update })),
        controller.signal,
      );
      onFinish(result());
    } catch (workError) {
      const error = workError instanceof Error ? workError : new Error(String(workError));
      if (options.command === "merge") {
        onCancel(error);
        return;
      }
      setProgress((current) =>
        current.files === "done" ? current : { ...current, files: "failed", check: "skipped" },
      );
      setFailure(error.message);
      setPage("failure");
    }
  };

  const review = result().selection;
  const groups = [...new Set(Object.values(origins))].flatMap((origin) => {
    const names = featureCatalog
      .filter(({ id }) => review.features.includes(id) && origins[id] === origin)
      .map(({ id, label }) =>
        origin === "needed" ? label + " for " + neededBy(id).join(", ") : label,
      );
    const heading =
      origin === "needed"
        ? "Added as needed"
        : origin === "you"
          ? "You chose"
          : origin === "rating"
            ? "From ratings"
            : "From " + origin;
    return names.length ? [[heading, names.join(", ")] as const] : [];
  });
  const advice = suggestions(ratings)
    .filter(({ id }) => isInstruction(id) && !declined.includes(id))
    .map(({ id }) => id);
  const reviewRows = [
    ["Folder", resolve(name) + (options.command === "create" ? " (new)" : "")],
    ["Manager", packageManagerLabel],
    ["Strictness", strictnessCopy[strictness ?? "none"].title],
    [
      "Include",
      (includes.map((p) => includeLabels[p]).join(", ") || "none") +
        (removed.length ? ", without " + removed.map(featureLabel).join(", ") : ""),
    ],
    ["", ""],
    ...groups,
    ...(advice.length ? [["Rating advice", advice.join(", ")]] : []),
  ].flatMap(([heading = "", value = ""]) => wrapReview(heading, value, width - 6));
  const reviewHeight = Math.max(1, height - 8 - warnings.length * 2);
  const lastOffset = Math.max(0, reviewRows.length - reviewHeight);
  const offset = Math.min(reviewOffset, lastOffset);
  const missingPnpm = progress.detail === "pnpm is not installed.";
  const recovery =
    progress.files === "done" && !missingPnpm
      ? "\n\nTo finish:\n  cd " +
        resolve(name) +
        "\n  " +
        (progress.install === "failed" ? packageManager + " install\n  " : "") +
        packageManager +
        " check"
      : "";
  const failureLines = useMemo(
    () =>
      ((failure ?? "") + recovery)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .flatMap((line) => wrapTerminalLine(line, Math.max(1, width - 2))),
    [failure, recovery, width],
  );
  const detailRows =
    progress.detail === undefined
      ? 0
      : Math.ceil((progress.detail.length + 6) / Math.max(1, width - 2));
  const failureHeight = Math.max(1, height - 10 - detailRows);
  const maxFailureOffset = Math.max(0, failureLines.length - failureHeight);
  useKeyboard((key) => {
    if (key.ctrl && key.name === "c") {
      controller.abort();
      onCancel(new Error("Generation cancelled."));
      return;
    }
    if (page === "failure") {
      if (key.name === "escape" || key.name === "return") onCancel(new Error(failure));
      if (key.name === "up") setFailureOffset((offset) => Math.min(maxFailureOffset, offset + 1));
      if (key.name === "down")
        setFailureOffset((offset) => Math.max(0, Math.min(offset, maxFailureOffset) - 1));
      return;
    }
    if (key.name !== "escape" && escapeArmed) {
      setEscapeArmed(false);
      setError(undefined);
    }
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
      if (key.name === "down") setReviewOffset(Math.min(offset + 1, lastOffset));
      if (key.name === "up") setReviewOffset(Math.max(0, offset - 1));
      return;
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      const step = Math.max(1, detailViewport - 1);
      const delta = key.name === "pageup" ? -1 : 1;
      setDetailOffset(Math.max(0, Math.min(lastDetailOffset, detailScroll + delta * step)));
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
      if (options.command === "create" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name.trim())) {
        setError("Invalid project name. Use lowercase letters, numbers, and hyphens.");
        setFocus("name");
        return;
      }
      if (folderError !== undefined) {
        setError(folderError);
        return;
      }
      if (autoMergePackageManager && mergeInspection?.status === "ambiguous") {
        setError("Choose pnpm or bun");
        return;
      }
      setReviewOffset(0);
      setPage("review");
      setError(undefined);
      return;
    }
    if (key.name === "down" || key.name === "up") {
      if (focus === "tree" && key.name === "up" && cursorIndex === 0) setFocus("ratings");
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

  if (page === "progress" || page === "failure") {
    const end = Math.max(
      failureHeight,
      failureLines.length -
        Math.min(failureOffset, Math.max(0, failureLines.length - failureHeight)),
    );
    const failureSuffix =
      " was created, but " + (progress.check === "failed" ? "checking" : "installing") + " failed";
    const heading =
      page === "failure"
        ? progress.files !== "done"
          ? "Could not create " + name
          : fitLine(name, width - 2 - failureSuffix.length) + failureSuffix
        : (options.command === "create" ? "Creating " : "Merging ") + name;
    return (
      <box flexDirection="column" width={width} height={height} padding={1}>
        <text>
          <b>{fitLine(heading, width - 2)}</b>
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
          {fitLine(
            progress.files === "done" ? `Files created in ${resolve(name)}` : "Creating files",
            width - 6,
          )}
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
          {progress.install === "running" ? "   " + elapsed : ""}
        </StatusMessage>
        {progress.detail !== undefined && <text>{"      " + progress.detail}</text>}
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
          Running checks
          {progress.check === "skipped"
            ? " (not run)"
            : progress.check === "running"
              ? "   " + elapsed
              : ""}
        </StatusMessage>
        {failure !== undefined && (
          <>
            <text> </text>
            {failureLines.slice(Math.max(0, end - failureHeight), end).map((line, index) => (
              <text key={index}>{line || " "}</text>
            ))}
            {failureLines.length > failureHeight && <text>↑↓ scroll error output</text>}
            <text>enter or esc exit · ctrl+c quit</text>
          </>
        )}
        {page === "progress" && (
          <>
            <text> </text>
            <text>ctrl+c stop (keeps the files)</text>
          </>
        )}
      </box>
    );
  }

  if (page === "review") {
    return (
      <box flexDirection="column" width={width} height={height} padding={1}>
        <text>
          <b>{options.command === "merge" ? "Review and merge" : "Review"}</b>
        </text>
        <text> </text>
        {reviewRows.slice(offset, offset + reviewHeight).map((line, i) => (
          <text key={i}>{"  " + (line || " ")}</text>
        ))}
        <text>
          {lastOffset > 0
            ? (offset > 0 ? "↑ more  " : "") + (offset < lastOffset ? "↓ more" : "")
            : " "}
        </text>
        {warnings.map((w) => (
          <text key={w.id}>{w.message} Enter continues without it.</text>
        ))}
        <text>
          {"  "}Next: {options.command} the files, install with {packageManager}, run the checks.
        </text>
        <text>{`  enter ${options.command}   esc back (keeps your choices)   ctrl+c quit`}</text>
      </box>
    );
  }

  return (
    <box flexDirection="column" width={width} height={height}>
      <text>
        <b> {options.command === "create" ? "New project" : "Merge agent stack"}</b>
      </text>
      <box flexDirection="row">
        <text>{` ${focus === "name" ? "›" : " "} Name        `}</text>
        <TextInput
          value={name}
          cursor={nameCursor}
          onCursorChange={setNameCursor}
          focused={focus === "name"}
          width={24}
          onChange={(value) => {
            setName(value);
            markChanged();
          }}
        />
      </box>
      <box flexDirection="row">
        <text>
          {` ${focus === "manager" ? "›" : " "} Manager     `}
          {autoMergePackageManager ? packageManagerLabel + " " : ""}
        </text>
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
        <text>{` ${focus === "strictness" ? "›" : " "} Strictness  `}</text>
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
        <text>{` ${focus === "include" ? "›" : " "} Include     `}</text>
        {includePresets.map((preset, index) => (
          <text key={preset}>
            {includes.includes(preset) ? "[✓]" : "[ ]"} {includeLabels[preset]}
            {focus === "include" && includeCursor === index ? "‹" : ""}
            {"  "}
          </text>
        ))}
      </box>
      <box flexDirection="row">
        <text>{` ${focus === "ratings" ? "›" : " "} Ratings     `}</text>
        {ratingNames.map((rating, index) => (
          <text key={rating}>
            {rating} {ratings[rating] === undefined ? "–" : String(ratings[rating])}
            {focus === "ratings" && ratingCursor === index ? "‹" : "   "}
          </text>
        ))}
      </box>
      {shownNoticeLines.map((line, index) => (
        <text key={index}>{line || " "}</text>
      ))}
      <box flexDirection="row" height={treeHeight + 2} flexShrink={0} overflow="hidden">
        <box
          flexDirection="column"
          flexGrow={1}
          height={treeHeight + 2}
          flexShrink={0}
          border
          borderStyle="single"
          title={`Features (${chosenCount} of ${featureCatalog.length} chosen)`}
          overflow="hidden"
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
                const id = value as OptionalFeatureId;
                const reasons = neededBy(id);
                if (reasons.length) {
                  setError(featureLabel(id) + " is needed by " + reasons.join(", ") + ".");
                  return;
                }
                const next = toggleConfiguratorChoice({
                  selected,
                  declined: excluded.includes(id) ? [...new Set([...declined, id])] : declined,
                  ratings,
                  id,
                });
                const adding = !features.includes(id);
                setIndividual(
                  next.selected.filter(
                    (item) => individual.includes(item) || (adding && item === id),
                  ),
                );
                setDeclined(next.declined.filter((item) => item !== id || !adding));
                setExcluded((current) =>
                  adding ? current.filter((item) => item !== id) : [...new Set([...current, id])],
                );
                markChanged();
              }}
            />
          </ScrollView>
        </box>
        <box
          flexDirection="column"
          width={detailsWidth}
          height={treeHeight + 2}
          flexShrink={0}
          border
          borderStyle="single"
          title={shortTitle}
          overflow="hidden"
        >
          {visibleDetailRows.map((line, index) => (
            <text key={`${detailScroll + index}:${line}`}>{line || " "}</text>
          ))}
          {detailHasScroll && treeHeight >= 2 && (
            <text>
              {(detailScroll > 0 ? "↑" : " ") +
                (detailScroll < lastDetailOffset ? "↓" : " ") +
                " PgUp/PgDn scroll"}
            </text>
          )}
        </box>
      </box>
      <text>
        {hiddenAbove > 0 || hiddenBelow > 0 ? " " : ""}
        {hiddenAbove > 0 ? `↑ ${hiddenAbove} more   ` : ""}
        {hiddenBelow > 0 ? `↓ ${hiddenBelow} more features` : ""}
      </text>
      <text>{" ←→ change   ↑↓ move   space select   enter review   ctrl+c quit"}</text>
    </box>
  );
}

function detailsFor(options: {
  readonly focus: FocusField;
  readonly cursorId: OptionalFeatureId | undefined;
  readonly strictness: StrictnessLevel | undefined;
  readonly includes: readonly IncludePreset[];
  readonly includeCursor: number;
  readonly ratings: Ratings;
  readonly ratingCursor: number;
  readonly origin: string | undefined;
  readonly reason: string;
  readonly removedPreset: StrictnessLevel | IncludePreset | undefined;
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
  if (options.focus === "manager")
    return { title: "Manager", lines: ["Choose pnpm or Bun to install packages and run checks."] };
  if (options.focus === "name") return { title: "Name", lines: ["Choose the project folder."] };
  const id = options.cursorId;
  if (id === undefined)
    return { title: "Details", lines: ["Select a feature to see what it does."] };
  const removed = options.removed.includes(id);
  return {
    title: featureCatalog.find((feature) => feature.id === id)?.label ?? "Details",
    lines: [
      featureBlurbs[id],
      "",
      ...(options.reason ? ["Needed by " + options.reason + "."] : []),
      removed
        ? (options.removedPreset === undefined
            ? ""
            : "Part of the " +
              (isStrictnessLevel(options.removedPreset)
                ? strictnessCopy[options.removedPreset].title
                : includeLabels[options.removedPreset]) +
              " preset. ") + "You removed it; press space to add it back."
        : options.selection.features.includes(id)
          ? options.origin === "you"
            ? "You selected it."
            : options.origin === "rating"
              ? "Suggested by a rating."
              : options.origin === "needed"
                ? "Included automatically."
                : "Part of the " + options.origin + " preset."
          : "Press space to add it.",
    ],
  };
}

function wrapReview(heading: string, value: string, width: number): string[] {
  const indent = 22;
  const available = Math.max(1, width - indent);
  const lines = [heading.padEnd(indent)];
  for (const word of value.split(" ")) {
    const parts = wrapTerminalLine(word, available);
    let current = lines.at(-1) ?? "";
    if (
      terminalWidth(current) > indent &&
      terminalWidth(current) + 1 + terminalWidth(parts[0] ?? "") > width
    ) {
      current = " ".repeat(indent);
      lines.push(current);
    }
    lines[lines.length - 1] =
      current + (terminalWidth(current) > indent ? " " : "") + (parts[0] ?? "");
    lines.push(...parts.slice(1).map((part) => " ".repeat(indent) + part));
  }
  return lines;
}

function terminalWidth(value: string): number {
  return (
    globalThis as typeof globalThis & { Bun: { stringWidth: (text: string) => number } }
  ).Bun.stringWidth(value);
}

function fitLine(value: string, width: number): string {
  const limit = Math.max(1, width);
  return terminalWidth(value) > limit
    ? (wrapTerminalLine(value, Math.max(1, limit - 1))[0] ?? "") + "…"
    : value;
}

/** Wraps prose at spaces, splitting a word only when it exceeds the row. */
function wrapWords(value: string, limit: number): string[] {
  if (value.length === 0) return [""];
  const rows: string[] = [];
  let row = "";
  for (const word of value.split(" ")) {
    for (const part of wrapTerminalLine(word, limit)) {
      if (row.length === 0) {
        row = part;
      } else if (terminalWidth(row) + 1 + terminalWidth(part) <= limit) {
        row += " " + part;
      } else {
        rows.push(row);
        row = part;
      }
    }
  }
  rows.push(row);
  return rows;
}

/** Breaks failure output into rows measured in terminal columns. */
function wrapTerminalLine(line: string, limit: number): string[] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const rows: string[] = [];
  let row = "";
  let columns = 0;
  const append = (text: string, cells: number): void => {
    if (columns > 0 && columns + cells > limit) {
      rows.push(row);
      row = "";
      columns = 0;
    }
    row += text;
    columns += cells;
  };
  for (const { segment } of segmenter.segment(line)) {
    if (segment === "\t") {
      const count = 8 - (columns % 8);
      for (let index = 0; index < count; index += 1) append(" ", 1);
    } else {
      append(segment, terminalWidth(segment));
    }
  }
  rows.push(row);
  return rows;
}
