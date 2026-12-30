import { describe, expect, it } from "vitest";

import {
  createCapabilityGraph,
  deriveCapabilitySelection,
  resolveCapabilities,
  CapabilityResolutionError,
  type CapabilityNode,
} from "../src/capability-graph.js";

const nodes: readonly CapabilityNode[] = [
  {
    id: "base",
    label: "Base",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: [],
  },
  {
    id: "middle",
    label: "Middle",
    scope: "project",
    parent: null,
    dependencies: ["base"],
    incompatibleWith: [],
  },
  {
    id: "feature",
    label: "Feature",
    scope: "project",
    parent: null,
    dependencies: ["middle"],
    incompatibleWith: [],
  },
  {
    id: "babel",
    label: "Babel",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: ["oxc"],
    choiceGroup: "compiler",
  },
  {
    id: "oxc",
    label: "Oxc",
    scope: "project",
    parent: null,
    dependencies: [],
    incompatibleWith: ["babel"],
    choiceGroup: "compiler",
  },
];
const graph = createCapabilityGraph(nodes);

describe("capability graph resolution", () => {
  it("resolves transitive dependencies in catalog order and records reasons", () => {
    expect(resolveCapabilities(graph, ["feature"])).toEqual({
      requested: ["feature"],
      resolved: ["base", "middle", "feature"],
      omitted: [],
      locked: ["base", "middle"],
      dependencies: {
        base: { requiredBy: ["middle"] },
        middle: { requiredBy: ["feature"] },
      },
    });
  });

  it("derives locked and incompatible interactive controls", () => {
    expect(deriveCapabilitySelection(graph, ["babel"])).toMatchObject({
      base: { selected: false, locked: false, incompatible: false, disabled: false },
      babel: { selected: true, locked: false, incompatible: false, disabled: false },
      oxc: { selected: false, locked: false, incompatible: true, disabled: true },
    });
  });

  it("rejects choice conflicts with both IDs and the declared rule", () => {
    expect(() => resolveCapabilities(graph, ["babel", "oxc"])).toThrow(
      /babel.*oxc.*choiceGroup.*compiler/i,
    );
  });

  it("rejects unknown dependencies by naming the IDs and rule", () => {
    const broken = createCapabilityGraph([
      ...nodes,
      {
        id: "broken",
        label: "Broken",
        scope: "project",
        parent: null,
        dependencies: ["missing"],
        incompatibleWith: [],
      },
    ]);
    expect(() => resolveCapabilities(broken, ["broken"])).toThrow(/missing.*broken.*dependencies/i);
    expect(() => resolveCapabilities(graph, ["missing"])).toThrow(CapabilityResolutionError);
  });
});
