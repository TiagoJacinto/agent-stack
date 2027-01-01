import { describe, expect, it } from "vitest";

import {
  catalogTree,
  lockReason,
  resolveConfiguratorSelection,
  toggleConfiguratorChoice,
  toggleRequested,
} from "../src/configurator-model.js";

describe("configurator model", () => {
  it("locks dependency rows and names why they stay selected", () => {
    const requested = toggleRequested([], "gitleaks");
    expect(requested).toEqual(["gitleaks"]);
    expect(lockReason("github-actions", requested)).toBe("Secret scanning");
    const tree = catalogTree(requested, "pnpm");
    const github = tree.find((node) => node.value === "github-actions");
    expect(github?.locked).toBe(true);
    expect(github?.checked).toBe(true);
    expect(github?.reason).toBe("Secret scanning");
  });

  it("hides child features until their parent is selected", () => {
    const tree = catalogTree([], "bun");
    expect(tree.some((node) => node.label === "Formatting")).toBe(true);
    expect(tree.some((node) => node.label === "Linting")).toBe(true);
    expect(tree.find((node) => node.label === "Linting")?.children ?? []).toEqual([]);
    const withLint = catalogTree(["oxlint"], "bun");
    expect(
      withLint
        .find((node) => node.label === "Linting")
        ?.children?.some((node) => node.label === "Anti-slop"),
    ).toBe(true);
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

  it("swaps mutually exclusive React Compiler backends instead of throwing", () => {
    const requested = toggleRequested(["vite-react", "react-compiler-babel"], "react-compiler-oxc");
    expect(requested).toEqual(["vite-react", "react-compiler-oxc"]);
    expect(() => catalogTree(requested, "pnpm")).not.toThrow();
  });

  it("adds Oxlint when Ultracite is selected without a linter", () => {
    const selection = resolveConfiguratorSelection({
      preset: undefined,
      selected: ["ultracite"],
      packageManager: "pnpm",
      ratings: {},
      without: [],
    });
    expect(selection.features).toContain("ultracite");
    expect(selection.features).toContain("oxlint");
  });

  it("shows rating suggestions on the tree and lets them be declined", () => {
    const tree = catalogTree([], "pnpm", { danger: 8 }, []);
    const strictTypes = tree.find((node) => node.value === "strict-types");
    expect(strictTypes?.checked).toBe(true);
    const declined = toggleConfiguratorChoice({
      selected: [],
      declined: [],
      ratings: { danger: 8 },
      id: "strict-types",
    });
    expect(declined.declined).toContain("strict-types");
    const after = catalogTree(declined.selected, "pnpm", { danger: 8 }, declined.declined);
    expect(after.find((node) => node.value === "strict-types")?.checked).toBe(false);
  });
});
