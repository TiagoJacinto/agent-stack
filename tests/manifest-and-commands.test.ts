import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createFeatureSelection, minimumSelection } from "../src/catalog.js";
import {
  appendResolutionHistory,
  createManifest,
  normalizeManifest,
  resolutionSnapshot,
} from "../src/manifest.js";
import { commandInventory, projectFiles, projectScripts } from "../src/project-template.js";
import { generateProject, mergeProject } from "../src/generator.js";
import { selectNonInteractive } from "../src/cli.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("manifest v2", () => {
  it("serializes the resolved selection and managed file hashes", () => {
    const selection = createFeatureSelection(["gitleaks", "vitest"]);
    const manifest = createManifest(selection, {
      "package.json": { capability: "core", sha256: "abc" },
    });
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.agentStackVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.selection.requested).toEqual(["gitleaks", "vitest"]);
    expect(manifest.selection.resolved).toContain("github-actions");
    expect(manifest.selection.omitted).toEqual([]);
    expect(manifest.selection.dependencies["github-actions"]).toEqual({ requiredBy: ["gitleaks"] });
    expect(manifest.managedFiles["package.json"]?.sha256).toBe("abc");
    expect(manifest.resolutionHistory).toHaveLength(1);
  });

  it("normalizes a v1 manifest while preserving its historical fields", () => {
    const normalized = normalizeManifest({
      schemaVersion: 1,
      initialPreset: "minimum",
      packageManager: "bun",
      features: ["vitest"],
      ratings: { danger: 5 },
    });
    expect(normalized.schemaVersion).toBe(2);
    expect(normalized.initialPreset).toBe("minimum");
    expect(normalized.packageManager).toBe("bun");
    expect(normalized.ratings).toEqual({ danger: 5 });
    expect(normalized.selection.dependencies.vitest).toEqual({ requiredBy: [] });
  });

  it("deduplicates consecutive snapshots and retains only the newest twenty", () => {
    const selection = createFeatureSelection(["vitest"]);
    const first = resolutionSnapshot(selection, "merge", "2026-01-01T00:00:00.000Z");
    expect(
      appendResolutionHistory([first], { ...first, at: "2026-01-02T00:00:00.000Z" }),
    ).toHaveLength(1);
    const history = Array.from({ length: 21 }, (_, index) => ({
      ...resolutionSnapshot(
        selection,
        "merge",
        `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      ),
      requested: [String(index)],
    })).reduce(appendResolutionHistory, [] as (typeof first)[]);
    expect(history).toHaveLength(20);
    expect(history[0]?.at).toBe("2026-01-02T00:00:00.000Z");
  });

  it("preserves earlier requests and recomputes dependency reasons across a merge", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-manifest-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await generateProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["gitleaks", "vitest"]),
    });
    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["oxfmt"]),
    });

    const manifest = JSON.parse(
      await readFile(join(directory, ".agent-stack/manifest.json"), "utf8"),
    );
    expect(manifest.selection.requested).toEqual(["gitleaks", "vitest", "oxfmt"]);
    expect(manifest.selection.dependencies["github-actions"]).toEqual({ requiredBy: ["gitleaks"] });
    expect(manifest.selection.dependencies).not.toHaveProperty("vitest");
  });

  it("records the CLI-injected Oxlint backend as Ultracite's dependency", () => {
    const selection = selectNonInteractive(
      {
        command: "create",
        targetDirectory: undefined,
        name: undefined,
        preset: undefined,
        features: "ultracite",
        packageManager: "pnpm",
        nonInteractive: true,
        ratings: {},
        without: [],
      },
      ["ultracite"],
    );
    expect(selection.requested).toEqual(["ultracite"]);
    expect(selection.features).toContain("oxlint");
    const manifest = createManifest(selection as ReturnType<typeof createFeatureSelection>);
    expect(manifest.selection.dependencies.oxlint).toEqual({ requiredBy: ["ultracite"] });
  });

  it("preserves graph dependency reasons for Minimum and explicit ultracite+oxlint", () => {
    const minimumManifest = createManifest(minimumSelection);
    expect(minimumManifest.selection.dependencies.oxlint).toEqual({ requiredBy: ["anti-slop"] });

    const explicitManifest = createManifest(createFeatureSelection(["ultracite", "oxlint"]));
    expect(explicitManifest.selection.requested).toEqual(["ultracite", "oxlint"]);
    expect(explicitManifest.selection.dependencies).not.toHaveProperty("oxlint");
  });

  it("migrates a v1 no-op merge once and keeps the second merge idempotent", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-manifest-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await generateProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["vitest"]),
    });
    const current = JSON.parse(
      await readFile(join(directory, ".agent-stack/manifest.json"), "utf8"),
    );
    await writeFile(
      join(directory, ".agent-stack/manifest.json"),
      `${JSON.stringify({ schemaVersion: 1, packageManager: "pnpm", features: current.features })}\n`,
    );
    await rm(join(directory, ".agent-stack/commands.json"));

    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["vitest"]),
    });
    const migrated = JSON.parse(
      await readFile(join(directory, ".agent-stack/manifest.json"), "utf8"),
    );
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.resolutionHistory).toHaveLength(1);
    expect(
      JSON.parse(await readFile(join(directory, ".agent-stack/commands.json"), "utf8"))
        .generatedCli,
    ).toEqual([]);
    const afterFirst = await readFile(join(directory, ".agent-stack/manifest.json"), "utf8");
    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["vitest"]),
    });
    expect(await readFile(join(directory, ".agent-stack/manifest.json"), "utf8")).toBe(afterFirst);
  });
});

describe("command inventory", () => {
  it("shares the generated script map with package scripts and documented commands", () => {
    const selection = createFeatureSelection(["vitest"]);
    const scripts = projectScripts(selection);
    const inventory = commandInventory(selection, scripts);
    expect(Object.keys(inventory.packageScripts)).toEqual(Object.keys(scripts));
    expect(inventory.packageScripts.dev?.longRunning).toBe(true);
    expect(inventory.documented.map(({ name }) => name)).toContain("check");
    expect(inventory.generatedCli).toEqual([]);
    const files = projectFiles("example", selection, { examples: true });
    expect(JSON.parse(files[".agent-stack/commands.json"]!)).toEqual(inventory);
    expect(files["README.md"]).toContain("pnpm check");
  });
});
