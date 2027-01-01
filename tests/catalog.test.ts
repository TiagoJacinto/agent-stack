import { describe, expect, it } from "vitest";

import {
  capabilityGraph,
  combinedPresetSelection,
  createFeatureSelection,
  featureCatalog,
  presetSelection,
  presets,
  refuseRequiredRemovals,
  type OptionalFeatureId,
} from "../src/catalog.js";
import { resolveCapabilities } from "../src/capability-graph.js";

const routeCapabilities = [
  ["control-plane-overview", "Overview"],
  ["control-plane-health", "Health"],
  ["control-plane-configuration", "Configuration"],
  ["control-plane-operations", "Operations"],
  ["control-plane-diagnostics", "Diagnostics"],
  ["control-plane-self-test", "Self-test"],
] as const;

const newCapabilities: readonly OptionalFeatureId[] = [
  "control-plane-template",
  ...routeCapabilities.map(([id]) => id),
  "tailwind",
  "radix-ui",
  "shadcn-ui",
  "playwright",
  "testing-library",
  "axe-checks",
];

describe("initial control-plane, UI, and verification capabilities", () => {
  it("registers the new catalog entries in the approved order with their labels", () => {
    expect(
      featureCatalog.slice(-newCapabilities.length).map(({ id, label }) => [id, label]),
    ).toEqual([
      ["control-plane-template", "Control-plane template"],
      ...routeCapabilities,
      ["tailwind", "Tailwind"],
      ["radix-ui", "Radix UI"],
      ["shadcn-ui", "shadcn/ui"],
      ["playwright", "Playwright"],
      ["testing-library", "Testing Library"],
      ["axe-checks", "axe accessibility checks"],
    ]);
  });

  it("makes control-plane-template optional and dependent on vite-react", () => {
    const node = capabilityGraph.byId.get("control-plane-template");
    expect(node).toMatchObject({
      label: "Control-plane template",
      scope: "project",
      parent: null,
      dependencies: ["vite-react"],
      incompatibleWith: [],
    });
    expect(resolveCapabilities(capabilityGraph, ["control-plane-template"])).toEqual({
      requested: ["control-plane-template"],
      resolved: ["vite-react", "control-plane-template"],
      omitted: [],
      locked: ["vite-react"],
      dependencies: { "vite-react": { requiredBy: ["control-plane-template"] } },
    });
  });

  it.each(routeCapabilities)(
    "scopes %s to the control plane and resolves it through control-plane-template",
    (id, label) => {
      const node = capabilityGraph.byId.get(id);
      expect(node).toMatchObject({
        label,
        scope: "control-plane-template",
        parent: "control-plane-template",
        dependencies: ["control-plane-template"],
        incompatibleWith: [],
      });
      expect(resolveCapabilities(capabilityGraph, [id])).toEqual({
        requested: [id],
        resolved: ["vite-react", "control-plane-template", id],
        omitted: [],
        locked: ["vite-react", "control-plane-template"],
        dependencies: {
          "vite-react": { requiredBy: ["control-plane-template"] },
          "control-plane-template": { requiredBy: [id] },
        },
      });
    },
  );

  it("requires no route when the control plane is selected", () => {
    const resolved = resolveCapabilities(capabilityGraph, ["control-plane-template"]).resolved;
    expect(resolved).toEqual(["vite-react", "control-plane-template"]);
    expect(
      resolved.some((id) => id.startsWith("control-plane-") && id !== "control-plane-template"),
    ).toBe(false);
  });

  it("resolves shadcn-ui through radix-ui to tailwind", () => {
    expect(capabilityGraph.byId.get("tailwind")).toMatchObject({
      label: "Tailwind",
      scope: "project",
      parent: null,
      dependencies: [],
    });
    expect(capabilityGraph.byId.get("radix-ui")).toMatchObject({
      label: "Radix UI",
      scope: "project",
      parent: null,
      dependencies: ["tailwind"],
    });
    expect(capabilityGraph.byId.get("shadcn-ui")).toMatchObject({
      label: "shadcn/ui",
      scope: "project",
      parent: null,
      dependencies: ["radix-ui"],
    });
    expect(resolveCapabilities(capabilityGraph, ["shadcn-ui"])).toEqual({
      requested: ["shadcn-ui"],
      resolved: ["tailwind", "radix-ui", "shadcn-ui"],
      omitted: [],
      locked: ["tailwind", "radix-ui"],
      dependencies: {
        tailwind: { requiredBy: ["radix-ui"] },
        "radix-ui": { requiredBy: ["shadcn-ui"] },
      },
    });
  });

  it("resolves axe-checks through testing-library and keeps playwright independent", () => {
    expect(capabilityGraph.byId.get("playwright")).toMatchObject({
      label: "Playwright",
      scope: "project",
      parent: null,
      dependencies: [],
    });
    expect(capabilityGraph.byId.get("testing-library")).toMatchObject({
      label: "Testing Library",
      scope: "project",
      parent: null,
      dependencies: [],
    });
    expect(capabilityGraph.byId.get("axe-checks")).toMatchObject({
      label: "axe accessibility checks",
      scope: "project",
      parent: null,
      dependencies: ["testing-library"],
    });
    expect(resolveCapabilities(capabilityGraph, ["axe-checks"])).toEqual({
      requested: ["axe-checks"],
      resolved: ["testing-library", "axe-checks"],
      omitted: [],
      locked: ["testing-library"],
      dependencies: { "testing-library": { requiredBy: ["axe-checks"] } },
    });
    expect(resolveCapabilities(capabilityGraph, ["playwright"])).toEqual({
      requested: ["playwright"],
      resolved: ["playwright"],
      omitted: [],
      locked: [],
      dependencies: {},
    });
  });

  it("omits ui-sdk from the catalog and graph", () => {
    expect(featureCatalog.map(({ id }) => id as string)).not.toContain("ui-sdk");
    expect(capabilityGraph.byId.has("ui-sdk")).toBe(false);
  });

  it("keeps Tailwind, Radix UI, and shadcn/ui composable without incompatibilities", () => {
    for (const id of ["tailwind", "radix-ui", "shadcn-ui"] as const) {
      expect(capabilityGraph.byId.get(id)?.incompatibleWith).toEqual([]);
    }
    expect(
      resolveCapabilities(capabilityGraph, ["tailwind", "radix-ui", "shadcn-ui"]).resolved,
    ).toEqual(["tailwind", "radix-ui", "shadcn-ui"]);
  });

  it("keeps the React Compiler integrations mutually exclusive", () => {
    expect(() =>
      resolveCapabilities(capabilityGraph, ["react-compiler-babel", "react-compiler-oxc"]),
    ).toThrow(/choiceGroup "react-compiler"/);
    expect(() => createFeatureSelection(["react-compiler-babel", "react-compiler-oxc"])).toThrow(
      /React Compiler integrations are mutually exclusive/,
    );
  });

  it("refuses to drop a feature that another selected feature still needs", () => {
    const selection = combinedPresetSelection(["medium"], "pnpm", [], ["oxlint"]);
    expect(selection.features).toContain("oxlint");
    expect(() => refuseRequiredRemovals(selection)).toThrow(/Cannot remove oxlint/);
    const allowed = combinedPresetSelection(
      ["medium", "control-plane"],
      "pnpm",
      [],
      ["control-plane-health"],
    );
    expect(allowed.features).not.toContain("control-plane-health");
    expect(allowed.omitted).toContain("control-plane-health");
    expect(() => refuseRequiredRemovals(allowed)).not.toThrow();
  });

  it("leaves every new capability out of every strictness level", () => {
    for (const preset of presets.filter((name) =>
      ["minimum", "low", "medium", "high", "maximum"].includes(name),
    )) {
      const selection = presetSelection(preset);
      expect(
        selection.features.filter((id) => (newCapabilities as readonly string[]).includes(id)),
      ).toEqual([]);
      expect(
        selection.requested.filter((id) => (newCapabilities as readonly string[]).includes(id)),
      ).toEqual([]);
    }
  });
});
