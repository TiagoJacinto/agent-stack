import { clear, runApp, text, type Key } from "tui";

import {
  createFeatureSelection,
  featureCatalog,
  packageManagers,
  presetSelection,
  presets,
  type FeatureSelection,
  type OptionalFeatureId,
  type PackageManager,
} from "./catalog.js";
import {
  isInstruction,
  ratingNames,
  suggestions,
  type RatingName,
  type Ratings,
  type SuggestionId,
} from "./ratings.js";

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

const ratingValues = [0, 2.5, 5, 7.5, 10] as const;

/** A compact, keyboard-first configurator. It intentionally uses only tui's public runApp API. */
export async function runConfigurator(options: ConfiguratorOptions): Promise<ConfiguratorResult> {
  let page: "tree" | "settings" | "review" = "tree";
  let cursor = 0;
  let name = options.name ?? "my-project";
  let packageManager: PackageManager = isPackageManager(options.packageManager)
    ? options.packageManager
    : "pnpm";
  let preset =
    options.preset && presets.includes(options.preset as (typeof presets)[number])
      ? (options.preset as (typeof presets)[number])
      : undefined;
  let selected = [...new Set(options.features)];
  if (preset) selected = [...presetSelection(preset, packageManager).requested];
  let ratings: Ratings = { ...options.ratings };
  const rows = featureCatalog;
  const settingsRows = ["name", "package-manager", "preset", ...ratingNames];
  let exit: ((result: ConfiguratorResult) => void) | undefined;
  let cancel: ((error: Error) => void) | undefined;

  const finish = (): void => {
    const suggested = suggestions(ratings)
      .filter(({ id }) => !options.without.includes(id))
      .map(({ id }) => (isInstruction(id) ? "agent-context" : id))
      .filter((id): id is OptionalFeatureId => featureCatalog.some((feature) => feature.id === id));
    const selection = preset
      ? presetSelection(preset, packageManager)
      : createFeatureSelection([...selected, ...suggested], packageManager);
    exit?.({
      targetDirectory: options.command === "merge" ? (options.targetDirectory ?? name) : name,
      selection,
      ratings,
    });
    // `exit` calls process.exit at once, which would end the CLI before it generates the project.
    app.stop();
  };

  const app = runApp({
    input: filteredTerminalInput(),
    output: filteredTerminalOutput(),
    fps: 10,
    view: (frame) => {
      // tui retains the previous frame for diff rendering. Clear it first because
      // the tree scroll window changes with the cursor, and stale rows or markers
      // would otherwise remain visible after moving up or down.
      clear(frame.cells);
      const title =
        options.command === "create" ? "Create better agent stack" : "Merge agent stack features";
      text(frame, 0, 0, title);
      text(
        frame,
        0,
        1,
        page === "tree"
          ? "Select capabilities"
          : page === "settings"
            ? "Configure project"
            : "Review and create",
      );
      if (page === "tree") {
        text(frame, 0, 3, "Space toggle  ↑↓ move  Enter continue  Esc cancel");
        text(frame, 0, 4, "Required capabilities are locked and show their reason.");
        text(frame, 0, 6, "[x] TypeScript + Node (required by every project) [locked]");
        text(frame, 0, 7, `[*] ${packageManager} (package manager) [locked]`);
        const resolved = createFeatureSelection(selected, packageManager).features;
        const visible = Math.max(1, frame.rect.rows - 12);
        const first = Math.max(0, Math.min(cursor - visible + 1, rows.length - visible));
        rows.slice(first, first + visible).forEach((row, visibleIndex) => {
          const index = first + visibleIndex;
          const checked = resolved.includes(row.id as OptionalFeatureId) ? "x" : " ";
          const locked =
            !selected.includes(row.id as OptionalFeatureId) &&
            resolved.includes(row.id as OptionalFeatureId);
          const marker = index === cursor ? ">" : " ";
          const reason = locked
            ? ` [locked: requires ${row.dependencies.join(", ") || row.parent || "core"}]`
            : "";
          text(
            frame,
            0,
            9 + visibleIndex,
            `${marker} ${row.parent ? "  " : ""}[${checked}] ${row.label}${reason}`,
          );
        });
        text(
          frame,
          0,
          frame.rect.rows - 2,
          `Selected: ${selected.length}  Dependencies update live`,
        );
      } else if (page === "settings") {
        text(frame, 0, 3, "↑↓ move  ←→ change  Enter review  Esc back");
        settingsRows.forEach((row, index) => {
          const marker = index === cursor ? ">" : " ";
          const value =
            row === "name"
              ? name
              : row === "package-manager"
                ? packageManager
                : row === "preset"
                  ? (preset ?? "individual features")
                  : formatRating(ratings[row as RatingName]);
          text(frame, 0, 5 + index, `${marker} ${row}: ${value}`);
        });
      } else {
        const reviewRequested = [
          ...selected,
          ...suggestions(ratings)
            .filter(({ id }) => !options.without.includes(id))
            .map(({ id }) => (isInstruction(id) ? "agent-context" : id))
            .filter((id): id is OptionalFeatureId =>
              featureCatalog.some((feature) => feature.id === id),
            ),
        ];
        const reviewFeatures = preset
          ? presetSelection(preset, packageManager).features
          : createFeatureSelection(reviewRequested, packageManager).features;
        text(frame, 0, 3, "Enter create/merge  Esc back");
        text(
          frame,
          0,
          5,
          `Project: ${options.command === "merge" ? (options.targetDirectory ?? name) : name}`,
        );
        text(frame, 0, 6, `Package manager: ${packageManager}`);
        text(frame, 0, 7, `Preset: ${preset ?? "individual features"}`);
        text(
          frame,
          0,
          8,
          `Features: ${reviewFeatures.length === 0 ? "core only" : reviewFeatures.join(", ")}`,
        );
        text(frame, 0, 10, "The project will be generated, dependencies installed, and check run.");
      }
    },
    keys: (key) => {
      if (key.ctrl && key.base === "c") {
        app.exit(130);
        return true;
      }
      if (key.name === "escape") {
        if (page === "tree") app.exit(1);
        else page = page === "review" ? "settings" : "tree";
        cursor = 0;
        return true;
      }
      if (key.name === "up" || key.name === "down") {
        const count = page === "tree" ? rows.length : page === "settings" ? settingsRows.length : 1;
        cursor = (cursor + (key.name === "down" ? 1 : -1) + count) % count;
        return true;
      }
      if (page === "tree") {
        if (key.base === "space") {
          const id = rows[cursor]?.id as OptionalFeatureId | undefined;
          const resolved = createFeatureSelection(selected, packageManager).features;
          if (id !== undefined && (selected.includes(id) || !resolved.includes(id))) {
            preset = undefined;
            selected = selected.includes(id)
              ? selected.filter((item) => item !== id)
              : [...selected, id];
          }
          return true;
        }
        if (key.name === "enter") {
          page = "settings";
          cursor = 0;
          return true;
        }
      } else if (page === "settings") {
        const row = settingsRows[cursor];
        if (row === "name" && key.name === "char") name += key.text;
        if (row === "name" && key.name === "backspace") name = name.slice(0, -1);
        if (key.name === "left" || key.name === "right") {
          const direction = key.name === "right" ? 1 : -1;
          if (row === "package-manager")
            packageManager =
              packageManagers[
                (packageManagers.indexOf(packageManager) + direction + packageManagers.length) %
                  packageManagers.length
              ]!;
          if (row === "preset") {
            const current = preset ? presets.indexOf(preset) : -1;
            const next = current + direction;
            preset = next < 0 ? undefined : presets[next % presets.length];
            if (preset !== undefined)
              selected = [...presetSelection(preset, packageManager).requested];
          }
          if (ratingNames.includes(row as RatingName)) {
            const rating = ratings[row as RatingName];
            const current =
              rating === undefined
                ? -1
                : ratingValues.indexOf(rating as (typeof ratingValues)[number]);
            const next = current + direction;
            ratings = {
              ...ratings,
              [row as RatingName]: next < 0 ? undefined : ratingValues[next % ratingValues.length],
            };
          }
        }
        if (key.name === "enter") {
          page = "review";
          cursor = 0;
        }
      } else if (key.name === "enter") finish();
      return true;
    },
  });
  return new Promise((resolve, reject) => {
    exit = resolve;
    cancel = reject;
    void app.done().then((code) => {
      if (code !== 0) cancel?.(new Error("Generation cancelled."));
    });
  });
}

function filteredTerminalInput() {
  const listeners = new Map<(chunk: Uint8Array) => void, (chunk: Uint8Array) => void>();
  return {
    isTTY: true,
    setRawMode: (mode: boolean) => process.stdin.setRawMode?.(mode),
    on: (_event: "data", listener: (chunk: Uint8Array) => void) => {
      const wrapped = (chunk: Uint8Array) => {
        const value = new TextDecoder().decode(chunk);
        const csi = String.fromCharCode(27) + "[";
        const clean = value
          .replace(new RegExp(`${csi}[0-9;]*t`, "g"), "")
          .replace(/[0-9]+;[0-9]+t;?[0-9]*t/g, "");
        if (clean.length > 0) listener(new TextEncoder().encode(clean));
      };
      listeners.set(listener, wrapped);
      process.stdin.on("data", wrapped);
    },
    off: (_event: "data", listener: (chunk: Uint8Array) => void) => {
      const wrapped = listeners.get(listener);
      if (wrapped) process.stdin.off("data", wrapped);
      listeners.delete(listener);
    },
    write: (bytes: string | Uint8Array) => process.stdin.write(bytes),
    resume: () => process.stdin.resume(),
    pause: () => process.stdin.pause(),
  };
}

function filteredTerminalOutput() {
  return {
    isTTY: process.stdout.isTTY,
    columns: process.stdout.columns,
    rows: process.stdout.rows,
    write: (bytes: string | Uint8Array) => {
      const value = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
      const clean = value
        .replace(`${String.fromCharCode(27)}[14t`, "")
        .replace(`${String.fromCharCode(27)}[16t`, "");
      if (clean.length > 0) process.stdout.write(clean);
    },
    on: (event: "resize", listener: () => void) => process.stdout.on(event, listener),
    off: (event: "resize", listener: () => void) => process.stdout.off(event, listener),
  };
}

function formatRating(value: number | undefined): string {
  return value === undefined ? "skip" : String(value);
}

function isPackageManager(value: string | undefined): value is PackageManager {
  return value !== undefined && packageManagers.includes(value as PackageManager);
}

export function keyForConfigurator(key: Key): string {
  return key.base;
}
