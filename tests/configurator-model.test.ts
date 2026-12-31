import { describe, expect, it } from "vitest";

import {
  catalogTree,
  lockReason,
  resolveConfiguratorSelection,
  toggleRequested,
} from "../src/configurator-model.js";

describe("configurator model", () => {
  it("locks dependency rows and names why they stay selected", () => {
    const requested = toggleRequested([], "gitleaks");
    expect(requested).toEqual(["gitleaks"]);
    expect(lockReason("github-actions", requested)).toBe("gitleaks");
    const tree = catalogTree(requested, "pnpm");
    const github = tree.find((node) => node.value === "github-actions");
    expect(github?.locked).toBe(true);
    expect(github?.checked).toBe(true);
    expect(github?.reason).toBe("gitleaks");
  });

  it("keeps TypeScript locked on the tree", () => {
    const tree = catalogTree([], "bun");
    expect(tree[0]).toMatchObject({
      label: "TypeScript + Node",
      locked: true,
      reason: "every project",
    });
    expect(tree[1]).toMatchObject({ label: "bun", locked: true, reason: "package manager" });
  });

  it("resolves individual features with live dependencies", () => {
    const selection = resolveConfiguratorSelection({
      preset: undefined,
      selected: ["gitleaks"],
      packageManager: "pnpm",
      ratings: {},
      without: [],
    });
    expect(selection.mode).toBe("features");
    expect(selection.features).toContain("github-actions");
    expect(selection.features).toContain("gitleaks");
  });
});
