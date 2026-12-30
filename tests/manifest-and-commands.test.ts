import { describe, expect, it } from "vitest";

import { createFeatureSelection } from "../src/catalog.js";
import {
  appendResolutionHistory,
  createManifest,
  normalizeManifest,
  resolutionSnapshot,
} from "../src/manifest.js";
import { commandInventory, projectFiles, projectScripts } from "../src/project-template.js";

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
});

describe("command inventory", () => {
  it("shares the generated script map with package scripts and documented commands", () => {
    const selection = createFeatureSelection(["vitest"]);
    const scripts = projectScripts(selection);
    const inventory = commandInventory(selection, scripts);
    expect(Object.keys(inventory.packageScripts)).toEqual(Object.keys(scripts));
    expect(inventory.packageScripts.dev?.longRunning).toBe(true);
    expect(inventory.documented.map(({ name }) => name)).toContain("check");
    expect(inventory.generatedCli.map(({ name }) => name)).toEqual(["create", "merge"]);
    const files = projectFiles("example", selection, { examples: true });
    expect(JSON.parse(files[".agent-stack/commands.json"]!)).toEqual(inventory);
    expect(files["README.md"]).toContain("pnpm check");
  });
});
