import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createFeatureSelection } from "../src/catalog.js";
import { generateProject, MergeConflictError, mergeProject } from "../src/generator.js";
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
        .managedFiles["src/control-plane/control-plane-app.tsx"],
    ).toMatchObject({ capability: "control-plane-template" });
  });

  it("retains overview data and invalid saved values for diagnosis", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-control-plane-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await generateProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["control-plane-template", "control-plane-configuration"]),
    });
    await writeFile(
      join(directory, ".agent-stack/control-plane.config.json"),
      JSON.stringify({ logLevel: "invalid", pollIntervalMs: 42, extra: true }),
    );
    const module = join(directory, "src/control-plane/adapters/reference.ts");
    const script = `import {referenceOverview,readConfiguration} from ${JSON.stringify(module)}; const input={status:"healthy",message:"ready",observedAt:"today",data:{count:2}}; console.log(JSON.stringify({ overview:referenceOverview([input]).data, config:await readConfiguration(${JSON.stringify(directory)})}));`;
    const { stdout } = await promisify(execFile)("bun", ["-e", script]);
    expect(JSON.parse(stdout)).toEqual({
      overview: [{ status: "healthy", message: "ready", observedAt: "today", data: { count: 2 } }],
      config: { logLevel: "invalid", pollIntervalMs: 42, extra: true },
    });
  });

  it("is byte-idempotent when the same resolved selection is merged again", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-control-plane-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await mkdir(directory);
    const selection = createFeatureSelection([
      "control-plane-template",
      "control-plane-overview",
      "control-plane-health",
      "control-plane-configuration",
    ]);

    await mergeProject({ targetDirectory: directory, selection });
    const first = await snapshot(directory);
    const repeated = await mergeProject({ targetDirectory: directory, selection });

    expect(repeated.files).toEqual([]);
    expect(await snapshot(directory)).toEqual(first);
  });

  it("preserves user-owned React files while adding the control plane", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-control-plane-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await generateProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["vite-react"]),
    });
    const main = "export const userMain = true;\n";
    const app = "export function App() { return <p>user-owned</p>; }\n";
    await writeFile(join(directory, "src/main.tsx"), main);
    await writeFile(join(directory, "src/app.tsx"), app);

    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["control-plane-template"]),
    });

    expect(await readFile(join(directory, "src/main.tsx"), "utf8")).toBe(main);
    expect(await readFile(join(directory, "src/app.tsx"), "utf8")).toBe(app);
    expect(
      JSON.parse(await readFile(join(directory, ".agent-stack/manifest.json"), "utf8"))
        .managedFiles["src/app.tsx"].capability,
    ).toBe("core");
  });

  it("updates an unchanged generated React shell when adding the control plane", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-control-plane-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await generateProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["vite-react"]),
    });

    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["control-plane-template"]),
    });

    expect(await readFile(join(directory, "src/app.tsx"), "utf8")).toContain(
      'import { ControlPlaneApp } from "./control-plane/control-plane-app";',
    );
  });

  it("reports edited managed control-plane files before writing any changes", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-control-plane-"));
    temporaryDirectories.push(workspace);
    const directory = join(workspace, "project");
    await mkdir(directory);
    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["control-plane-template"]),
    });
    const managedPath = join(directory, "src/control-plane/control-plane-app.tsx");
    await writeFile(managedPath, `${await readFile(managedPath, "utf8")}\n// user edit\n`);
    const before = await snapshot(directory);

    await expect(
      mergeProject({
        targetDirectory: directory,
        selection: createFeatureSelection(["control-plane-health"]),
      }),
    ).rejects.toMatchObject({
      name: "MergeConflictError",
      conflicts: [
        "src/control-plane/control-plane-app.tsx: managed control-plane file changed since last generation",
      ],
    } satisfies Partial<MergeConflictError>);
    expect(await snapshot(directory)).toEqual(before);
  });
});

async function snapshot(directory: string, root = directory): Promise<Record<string, string>> {
  const entries = await readdir(directory, { withFileTypes: true });
  const snapshots = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return snapshot(path, root);
      return { [path.slice(root.length + 1)]: await readFile(path, "utf8") };
    }),
  );
  return Object.assign({}, ...snapshots);
}
