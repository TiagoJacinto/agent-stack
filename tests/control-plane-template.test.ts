import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createFeatureSelection } from "../src/catalog.js";
import { generateProject } from "../src/generator.js";
import { controlPlaneFiles } from "../src/control-plane-template.js";
import { commandInventory, projectScripts } from "../src/project-template.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("control-plane template", () => {
  it("generates only selected routes and registers only those routes", () => {
    const selection = createFeatureSelection(["control-plane-template", "control-plane-health"]);
    const files = controlPlaneFiles(selection);
    expect(files["src/control-plane/routes/health.tsx"]).toBeDefined();
    expect(files["src/control-plane/routes/diagnostics.tsx"]).toBeUndefined();
    expect(files["src/control-plane/route-registry.ts"]).toContain("healthRoute");
    expect(files["src/control-plane/route-registry.ts"]).not.toContain("diagnosticsRoute");
  });

  it("records the smoke command and deterministic configuration artifact", async () => {
    const selection = createFeatureSelection([
      "control-plane-template",
      "control-plane-configuration",
    ]);
    const scripts = projectScripts(selection);
    expect(scripts["control-plane:smoke"]).toBe("tsx tools/control-plane-smoke.ts");
    expect(commandInventory(selection, scripts).generatedCli).toEqual([
      { name: "control-plane:smoke", command: "tsx tools/control-plane-smoke.ts", args: [] },
    ]);
    const directory = join(await mkdtemp(join(tmpdir(), "agent-stack-control-plane-")), "project");
    temporaryDirectories.push(directory.slice(0, directory.lastIndexOf("/")));
    await generateProject({ targetDirectory: directory, selection });
    expect(
      JSON.parse(await readFile(join(directory, ".agent-stack/control-plane.config.json"), "utf8")),
    ).toEqual({
      logLevel: "info",
      pollIntervalMs: 5000,
    });
    expect(
      JSON.parse(await readFile(join(directory, ".agent-stack/manifest.json"), "utf8"))
        .managedFiles["src/control-plane/ControlPlaneApp.tsx"],
    ).toMatchObject({ capability: "control-plane-template" });
  });
});
