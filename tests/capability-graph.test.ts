import { describe, expect, it } from "vitest";

import {
  createCapabilityGraph,
  deriveCapabilitySelection,
  resolveCapabilities,
  CapabilityResolutionError,
  type CapabilityNode,
} from "../src/capability-graph.js";
import { interactiveSelectionState } from "../src/catalog.js";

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
  it("resolves transitive dependencies in topological order and records reasons", () => {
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

  it("orders dependencies before dependents even when declared later in catalog order", () => {
    const outOfOrder = createCapabilityGraph([
      {
        id: "top",
        label: "Top",
        scope: "project",
        parent: null,
        dependencies: ["leaf"],
        incompatibleWith: [],
      },
      {
        id: "independent",
        label: "Independent",
        scope: "project",
        parent: null,
        dependencies: [],
        incompatibleWith: [],
      },
      {
        id: "leaf",
        label: "Leaf",
        scope: "project",
        parent: null,
        dependencies: [],
        incompatibleWith: [],
      },
    ]);
    expect(resolveCapabilities(outOfOrder, ["top", "independent"])).toEqual({
      requested: ["top", "independent"],
      resolved: ["independent", "leaf", "top"],
      omitted: [],
      locked: ["leaf"],
      dependencies: {
        leaf: { requiredBy: ["top"] },
      },
    });
  });

  it("records multiple direct requirers in resolved order", () => {
    const sharedDep = createCapabilityGraph([
      {
        id: "shared",
        label: "Shared",
        scope: "project",
        parent: null,
        dependencies: [],
        incompatibleWith: [],
      },
      {
        id: "first",
        label: "First",
        scope: "project",
        parent: null,
        dependencies: ["shared"],
        incompatibleWith: [],
      },
      {
        id: "second",
        label: "Second",
        scope: "project",
        parent: null,
        dependencies: ["shared"],
        incompatibleWith: [],
      },
    ]);
    expect(resolveCapabilities(sharedDep, ["second", "first"])).toEqual({
      requested: ["second", "first"],
      resolved: ["shared", "first", "second"],
      omitted: [],
      locked: ["shared"],
      dependencies: {
        shared: { requiredBy: ["first", "second"] },
      },
    });
  });

  it("derives locked, asymmetric, and transitive incompatible interactive controls without throwing", () => {
    const asymmetricAndTransitive = createCapabilityGraph([
      {
        id: "dep-x",
        label: "Dep X",
        scope: "project",
        parent: null,
        dependencies: [],
        incompatibleWith: [],
      },
      {
        id: "selected-s",
        label: "Selected S",
        scope: "project",
        parent: null,
        dependencies: [],
        incompatibleWith: ["dep-x"],
      },
      {
        id: "needs-x",
        label: "Needs X",
        scope: "project",
        parent: null,
        dependencies: ["dep-x"],
        incompatibleWith: [],
      },
      {
        id: "asymmetric-a",
        label: "Asymmetric A",
        scope: "project",
        parent: null,
        dependencies: [],
        incompatibleWith: ["selected-s"],
      },
    ]);

    expect(deriveCapabilitySelection(asymmetricAndTransitive, ["selected-s"])).toEqual({
      "dep-x": {
        id: "dep-x",
        selected: false,
        locked: false,
        incompatible: true,
        disabled: true,
      },
      "selected-s": {
        id: "selected-s",
        selected: true,
        locked: false,
        incompatible: false,
        disabled: false,
      },
      "needs-x": {
        id: "needs-x",
        selected: false,
        locked: false,
        incompatible: true,
        disabled: true,
      },
      "asymmetric-a": {
        id: "asymmetric-a",
        selected: false,
        locked: false,
        incompatible: true,
        disabled: true,
      },
    });

    expect(deriveCapabilitySelection(graph, ["babel", "oxc"])).toMatchObject({
      base: { selected: false, locked: false, incompatible: false, disabled: false },
      babel: { selected: true, locked: false, incompatible: true, disabled: true },
      oxc: { selected: true, locked: false, incompatible: true, disabled: true },
    });
  });

  it("derives catalog-level interactive selection state", () => {
    expect(interactiveSelectionState(["react-compiler-babel"])).toMatchObject({
      "vite-react": { selected: true, locked: true, incompatible: false, disabled: true },
      "react-compiler-babel": {
        selected: true,
        locked: false,
        incompatible: false,
        disabled: false,
      },
      "react-compiler-oxc": {
        selected: false,
        locked: false,
        incompatible: true,
        disabled: true,
      },
    });
  });

  it("rejects choice conflicts with both IDs and the declared rule", () => {
    expect(() => resolveCapabilities(graph, ["babel", "oxc"])).toThrow(
      /^Capabilities "babel" and "oxc" conflict by declared choiceGroup "compiler" rule\.$/,
    );
  });

  it("rejects dependency cycles, duplicate IDs, and unknown dependencies", () => {
    const cyclic = createCapabilityGraph([
      {
        id: "a",
        label: "A",
        scope: "project",
        parent: null,
        dependencies: ["b"],
        incompatibleWith: [],
      },
      {
        id: "b",
        label: "B",
        scope: "project",
        parent: null,
        dependencies: ["a"],
        incompatibleWith: [],
      },
    ]);
    expect(() => resolveCapabilities(cyclic, ["a"])).toThrow(/dependency cycle/i);

    expect(() =>
      createCapabilityGraph([
        {
          id: "dup",
          label: "Dup 1",
          scope: "project",
          parent: null,
          dependencies: [],
          incompatibleWith: [],
        },
        {
          id: "dup",
          label: "Dup 2",
          scope: "project",
          parent: null,
          dependencies: [],
          incompatibleWith: [],
        },
      ]),
    ).toThrow(/Duplicate capability "dup"/);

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
