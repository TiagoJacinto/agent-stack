import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as typescript from "typescript";
import { afterEach, describe, expect, it } from "vitest";

import {
  createFeatureSelection,
  featureCatalog,
  highSelection,
  lowSelection,
  maximumSelection,
  mediumSelection,
  minimumSelection,
  shippingGates,
  type FeatureSelection,
  type OptionalFeatureId,
} from "../src/catalog.js";
import { generateProject, MergeConflictError, mergeProject } from "../src/generator.js";
import { projectChecks, projectScripts } from "../src/project-template.js";
import { missingChecks } from "../src/scripts.js";
import {
  evaluateGeneratedModule,
  generatedConfigModules,
  parseWorkflow,
} from "./artifact-semantics.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("generateProject", () => {
  it("generates the Minimum preset and records the selection", async () => {
    const workspace = await createTemporaryDirectory();
    const targetDirectory = join(workspace, "Example Project");

    const result = await generateProject({ targetDirectory, selection: minimumSelection });

    expect(result.files).toContain(".agent-stack/manifest.json");
    const manifest = JSON.parse(
      await readFile(join(targetDirectory, ".agent-stack/manifest.json"), "utf8"),
    ) as { initialPreset: string; features: string[] };
    const packageJson = JSON.parse(
      await readFile(join(targetDirectory, "package.json"), "utf8"),
    ) as { name: string; scripts: Record<string, string> };

    expect(manifest.initialPreset).toBe("minimum");
    expect(manifest.features).toContain("vitest");
    expect(packageJson.name).toBe("example-project");
    expect(Object.keys(packageJson.scripts)).toEqual(
      expect.arrayContaining(["dev", "build", "test", "check"]),
    );
  });

  it("generates the Low preset with routine internal shipping gates", async () => {
    const workspace = await createTemporaryDirectory();
    const targetDirectory = join(workspace, "Low Project");

    const result = await generateProject({ targetDirectory, selection: lowSelection });

    const manifest = JSON.parse(
      await readFile(join(targetDirectory, ".agent-stack/manifest.json"), "utf8"),
    ) as { initialPreset: string; features: string[] };
    const packageJson = JSON.parse(
      await readFile(join(targetDirectory, "package.json"), "utf8"),
    ) as { devDependencies: Record<string, string>; scripts: Record<string, string> };

    expect(manifest.initialPreset).toBe("low");
    expect(manifest.features).toEqual(
      expect.arrayContaining(["vitest", "gitleaks", "dependency-audit"]),
    );
    expect(packageJson.devDependencies).not.toHaveProperty("@fast-check/vitest");
    expect(packageJson.devDependencies).not.toHaveProperty("@stryker-mutator/core");
    expect(packageJson.scripts).not.toHaveProperty("mutation");
    expect(result.files).not.toContain("stryker.config.mjs");
    const policy = JSON.parse(
      await readFile(join(targetDirectory, ".agent-stack/shipping-gates.json"), "utf8"),
    ) as { gates: string[] };
    expect(policy.gates).toEqual(shippingGates(lowSelection));
  });

  it("generates Medium, High, and Maximum with cumulative gate policies", async () => {
    const workspace = await createTemporaryDirectory();
    const selections = [mediumSelection, highSelection, maximumSelection] as const;

    for (const selection of selections) {
      const targetDirectory = join(workspace, selection.preset ?? "preset");
      await generateProject({ targetDirectory, selection });
      const policy = JSON.parse(
        await readFile(join(targetDirectory, ".agent-stack/shipping-gates.json"), "utf8"),
      ) as { gates: string[] };

      expect(policy).toEqual({ gates: shippingGates(selection) });
    }

    const highPackage = JSON.parse(
      await readFile(join(workspace, "high", "package.json"), "utf8"),
    ) as { devDependencies: Record<string, string>; scripts: Record<string, string> };
    expect(highPackage.devDependencies).toHaveProperty("@fast-check/vitest");
    expect(highPackage.devDependencies).toHaveProperty("@stryker-mutator/core");
    expect(highPackage.scripts.mutation).toBe("stryker run");
  });

  it("resolves dependencies and omits unselected optional features", async () => {
    const workspace = await createTemporaryDirectory();
    const targetDirectory = join(workspace, "Custom Project");

    await generateProject({
      targetDirectory,
      selection: createFeatureSelection(["oxfmt", "vitest", "gitleaks"]),
    });

    const manifest = JSON.parse(
      await readFile(join(targetDirectory, ".agent-stack/manifest.json"), "utf8"),
    ) as { selection: { mode: string; requested: string[]; resolved: string[] } };
    const packageJson = JSON.parse(
      await readFile(join(targetDirectory, "package.json"), "utf8"),
    ) as { devDependencies: Record<string, string> };

    expect(manifest.selection).toEqual({
      mode: "features",
      requested: ["oxfmt", "vitest", "gitleaks"],
      resolved: [
        "typescript-node-pnpm",
        "obvious-scripts",
        "oxfmt",
        "vitest",
        "github-actions",
        "gitleaks",
      ],
      omitted: [],
      dependencies: { "github-actions": { requiredBy: ["gitleaks"] } },
    });
    expect(packageJson.devDependencies).not.toHaveProperty("oxlint");
    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.jobs.verify?.steps).toContainEqual({ uses: "gitleaks/gitleaks-action@v2" });
    await expect(readFile(join(targetDirectory, "AGENTS.md"), "utf8")).rejects.toThrow();
  });

  it("refuses to overwrite a non-empty directory", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(join(targetDirectory, "human-work.txt"), "keep me", "utf8");

    await expect(generateProject({ targetDirectory, selection: minimumSelection })).rejects.toThrow(
      `Target directory is not empty:\n${targetDirectory}`,
    );
  });

  it("merges generated capabilities without replacing existing project content", async () => {
    const targetDirectory = await createTemporaryDirectory();
    const existingPackage = {
      name: "existing-package",
      version: "9.8.7",
      description: "Human-authored metadata",
      scripts: { existing: "echo existing" },
      dependencies: { picocolors: "^1.1.1" },
    };
    await writeFile(
      join(targetDirectory, "package.json"),
      `${JSON.stringify(existingPackage, null, 2)}\n`,
      "utf8",
    );
    await writeFile(join(targetDirectory, "README.md"), "# Existing project\n", "utf8");
    await writeFile(join(targetDirectory, "src.ts"), "export const existing = true;\n", "utf8");

    const result = await mergeProject({ targetDirectory, selection: minimumSelection });

    const packageJson = JSON.parse(
      await readFile(join(targetDirectory, "package.json"), "utf8"),
    ) as {
      name: string;
      version: string;
      description: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(packageJson).toMatchObject(existingPackage);
    expect(packageJson.scripts.existing).toBe("echo existing");
    expect(packageJson.scripts.test).toBe("vitest run --passWithNoTests");
    expect(packageJson.devDependencies).toHaveProperty("vitest");
    await expect(readFile(join(targetDirectory, "README.md"), "utf8")).resolves.toEqual(
      expect.stringContaining("# Existing project"),
    );
    await expect(readFile(join(targetDirectory, "README.md"), "utf8")).resolves.toContain(
      "<!-- agent-stack:start -->",
    );
    await expect(readFile(join(targetDirectory, "src.ts"), "utf8")).resolves.toBe(
      "export const existing = true;\n",
    );
    await expect(readFile(join(targetDirectory, "src/index.ts"), "utf8")).rejects.toThrow();
    await expect(readFile(join(targetDirectory, "tests/index.test.ts"), "utf8")).rejects.toThrow();
    expect(result.files).toContain("package.json");
  });

  it("preserves an existing package test script", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "package.json"),
      `${JSON.stringify({ name: "existing", scripts: { test: "vitest run" } }, null, 2)}\n`,
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const packageJson = JSON.parse(
      await readFile(join(targetDirectory, "package.json"), "utf8"),
    ) as {
      scripts: Record<string, string>;
    };
    expect(packageJson.scripts.test).toBe("vitest run");
  });

  it("merges structured configuration and is idempotent", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "package.json"),
      `${JSON.stringify({ name: "existing", scripts: { custom: "echo custom" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      join(targetDirectory, "tsconfig.json"),
      `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2023",
            paths: { "@/*": ["src/*"] },
          },
          include: ["custom/**/*.ts"],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  rules: { "no-alert": "warn" },\n});\n',
      "utf8",
    );
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      "name: Existing CI\n\non:\n  push:\n    branches: [develop]\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n",
      "utf8",
    );

    const first = await mergeProject({ targetDirectory, selection: minimumSelection });
    const tsconfig = JSON.parse(await readFile(join(targetDirectory, "tsconfig.json"), "utf8")) as {
      compilerOptions: { paths: Record<string, string[]> };
      include: string[];
    };
    const oxlint = evaluateGeneratedModule<{
      extends: { id: string }[];
      rules: Record<string, string>;
    }>(await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"));
    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );

    expect(first.files).toContain("tsconfig.json");
    expect(tsconfig.compilerOptions.paths["@/*"]).toEqual(["src/*"]);
    expect(tsconfig.include).toEqual(["src/**/*.ts", "tests/**/*.ts", "custom/**/*.ts"]);
    expect(oxlint.rules).toEqual({ "no-alert": "warn" });
    expect(oxlint.extends.map(({ id }) => id)).toEqual(["ultracite-core", "ultracite-anti-slop"]);
    expect(workflow.triggers).toEqual(
      expect.objectContaining({ pull_request: {}, push: { branches: ["develop", "main"] } }),
    );
    expect(workflow.jobs).toEqual(
      expect.objectContaining({
        build: { steps: [{ run: "echo build" }] },
        verify: expect.objectContaining({
          steps: expect.arrayContaining([{ uses: "actions/checkout@v4" }]),
        }),
      }),
    );

    const second = await mergeProject({ targetDirectory, selection: minimumSelection });
    expect(second.files).toEqual([]);
  });

  it("merges JSONC TypeScript config and adds a missing Vitest test object", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "tsconfig.json"),
      '{\n  // Keep the existing compiler target.\n  "compilerOptions": { "target": "ES2023", },\n}\n',
      "utf8",
    );
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ coverage: {} });\n',
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const tsconfig = JSON.parse(await readFile(join(targetDirectory, "tsconfig.json"), "utf8")) as {
      compilerOptions: { target: string };
    };
    const vitest = evaluateGeneratedModule<{ test: { include: string[] } }>(
      await readFile(join(targetDirectory, "vitest.config.ts"), "utf8"),
    );
    expect(tsconfig.compilerOptions.target).toBe("ES2023");
    expect(vitest.test.include).toEqual(["tests/**/*.test.ts"]);
  });

  it("merges quoted and inline workflow structures without losing options", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      'name: Existing CI\n\n"on": { "push": { "branches": ["develop"], "paths": ["src/**"] } }\n\n"jobs":\n  verify:\n    runs-on: ubuntu-latest\n    steps: [{ run: "echo existing" }] # keep\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflowPath = join(targetDirectory, ".github/workflows/ci.yml");
    const workflowContent = await readFile(workflowPath, "utf8");
    const workflow = parseWorkflow(workflowContent);
    expect(workflow.jobs.verify?.steps).toEqual(
      expect.arrayContaining([{ run: '"echo existing"' }, { uses: "actions/checkout@v4" }]),
    );
    expect(workflow.triggers.push).toEqual({
      branches: ["develop", "main"],
      paths: ["src/**"],
    });
  });

  it("ignores commented configuration tokens and preserves aliased linter imports", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n// defineConfig({ extends: [] })\n\nexport default defineConfig({\n  /* extends: [custom] */\n});\n',
      "utf8",
    );
    await writeFile(
      join(targetDirectory, "stryker.config.mjs"),
      'export default {\n  // testRunner: "jest"\n};\n',
      "utf8",
    );
    await writeFile(
      join(targetDirectory, "eslint.config.mjs"),
      'import ultraciteCore from "ultracite/eslint/core";\n\n// export default ignored\nexport default ultraciteCore;\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite", "eslint", "mutation-testing"]),
    });

    const oxlint = evaluateGeneratedModule<{ extends: { id: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    const eslint = evaluateGeneratedModule<{ id: string }>(
      await readFile(join(targetDirectory, "eslint.config.mjs"), "utf8"),
    );
    const stryker = evaluateGeneratedModule<{ testRunner: string }>(
      await readFile(join(targetDirectory, "stryker.config.mjs"), "utf8"),
    );
    expect(oxlint.extends.map(({ id }) => id)).toEqual(["ultracite-core"]);
    expect(eslint.id).toBe("eslint-core");
    expect(stryker.testRunner).toBe("vitest");
  });

  it("deduplicates reordered plugin entries and preserves inline comments", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  jsPlugins: [{ specifier: "./tools/oxlint/anti-slop/index.ts", name: "anti-slop" } // keep\n  ],\n});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "anti-slop"]),
    });

    const config = evaluateGeneratedModule<{ jsPlugins: { name: string; specifier: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    expect(config.jsPlugins).toEqual([
      { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    ]);
  });

  it("merges both linter configurations without duplicate entries", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  rules: { "no-alert": "warn" },\n});\n',
      "utf8",
    );
    await writeFile(
      join(targetDirectory, "eslint.config.mjs"),
      'import custom from "custom";\n\nexport default [custom];\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "eslint", "ultracite"]),
    });

    const oxlint = evaluateGeneratedModule<{ extends: { id: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    const eslint = evaluateGeneratedModule<{ id: string }[]>(
      await readFile(join(targetDirectory, "eslint.config.mjs"), "utf8"),
    );
    expect(oxlint.extends.map(({ id }) => id)).toEqual(["ultracite-core"]);
    expect(eslint.map(({ id }) => id)).toEqual(["custom-eslint", "eslint-core"]);
  });

  it("recognizes multiline imports when merging configuration", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import {\n  defineConfig,\n} from "oxlint";\n\nexport default defineConfig({});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{ extends: { id: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    expect(config.extends.map(({ id }) => id)).toEqual(["ultracite-core"]);
  });

  it("merges array entries by normalized values", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      "import { defineConfig } from \"vitest/config\";\n\nexport default defineConfig({\n  test: { include: ['tests/**/*.test.ts', 'tests,unit/**/*.ts'] },\n});\n",
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const config = evaluateGeneratedModule<{ test: { include: string[] } }>(
      await readFile(join(targetDirectory, "vitest.config.ts"), "utf8"),
    );
    expect(config.test.include).toEqual(["tests/**/*.test.ts", "tests,unit/**/*.ts"]);
  });

  it("preserves a multiline ESLint object export", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "eslint.config.mjs"),
      'export default {\n  rules: { "no-alert": "warn" },\n};\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["eslint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{ rules: Record<string, string> }[]>(
      await readFile(join(targetDirectory, "eslint.config.mjs"), "utf8"),
    );
    expect(config).toEqual([{ rules: { "no-alert": "warn" } }, { id: "eslint-core" }]);
  });

  it("reports a scalar linter array collision before writing", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\nimport existing from "custom";\n\nexport default defineConfig({\n  extends: existing,\n});\n',
      "utf8",
    );

    await expect(
      mergeProject({
        targetDirectory,
        selection: createFeatureSelection(["oxlint", "ultracite"]),
      }),
    ).rejects.toThrow("oxlint.config.ts.extends");
    await expect(readFile(join(targetDirectory, "tsconfig.json"), "utf8")).rejects.toThrow();
  });

  it("reports an import binding collision before writing", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\nimport core from "custom";\n\nexport default defineConfig({});\n',
      "utf8",
    );

    await expect(
      mergeProject({
        targetDirectory,
        selection: createFeatureSelection(["oxlint", "ultracite"]),
      }),
    ).rejects.toThrow("oxlint.config.ts:import core");
  });

  it("recognizes default and named bindings in one import", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import custom, { defineConfig } from "oxlint";\n\nexport default defineConfig({});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{ extends: { id: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    expect(config.extends.map(({ id }) => id)).toEqual(["ultracite-core"]);
  });

  it("recognizes imports with trailing comments", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint"; // keep\n\nexport default defineConfig({});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{ extends: { id: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    expect(config.extends.map(({ id }) => id)).toEqual(["ultracite-core"]);
  });

  it("merges quoted configuration keys", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\nimport custom from "custom";\n\nexport default defineConfig({ "extends": [custom] });\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{ extends: { id: string }[] }>(
      await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"),
    );
    expect(config.extends.map(({ id }) => id)).toEqual(["custom-eslint", "ultracite-core"]);
  });

  it("merges Vitest includes within the test configuration", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  coverage: {\n    include: ["coverage/**/*.ts"],\n  },\n  test: {},\n});\n',
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const config = evaluateGeneratedModule<{
      coverage: { include: string[] };
      test: { include: string[] };
    }>(await readFile(join(targetDirectory, "vitest.config.ts"), "utf8"));
    expect(config.coverage.include).toEqual(["coverage/**/*.ts"]);
    expect(config.test.include).toEqual(["tests/**/*.test.ts"]);
  });

  it("merges a quoted Vitest test key", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({ "test": {} });\n',
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const config = evaluateGeneratedModule<{ test: { include: string[] } }>(
      await readFile(join(targetDirectory, "vitest.config.ts"), "utf8"),
    );
    expect(config.test.include).toEqual(["tests/**/*.test.ts"]);
  });

  it("preserves comments when merging array entries", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  test: { include: ["tests/**/*.spec.ts", // keep\n  ] },\n});\n',
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const config = evaluateGeneratedModule<{ test: { include: string[] } }>(
      await readFile(join(targetDirectory, "vitest.config.ts"), "utf8"),
    );
    expect(config.test.include).toEqual(["tests/**/*.spec.ts", "tests/**/*.test.ts"]);
  });

  it("merges an array with a trailing comment", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      'import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  test: { include: ["tests/**/*.spec.ts"] // keep\n  },\n});\n',
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const config = evaluateGeneratedModule<{ test: { include: string[] } }>(
      await readFile(join(targetDirectory, "vitest.config.ts"), "utf8"),
    );
    expect(config.test.include).toEqual(["tests/**/*.spec.ts", "tests/**/*.test.ts"]);
  });

  it("reports an aliased Stryker export before writing", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "stryker.config.mjs"),
      'const config = { testRunner: "vitest" };\nexport default config;\n',
      "utf8",
    );

    await expect(
      mergeProject({
        targetDirectory,
        selection: createFeatureSelection(["mutation-testing"]),
      }),
    ).rejects.toThrow("stryker.config.mjs:export default");
    await expect(readFile(join(targetDirectory, "package.json"), "utf8")).rejects.toThrow();
  });

  it("merges block-style workflow branches", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      "name: Existing CI\n\non:\n  push:\n    branches:\n      - develop\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n",
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.triggers.push).toEqual({ branches: ["develop", "main"] });
  });

  it("normalizes flow-style workflow triggers before merging", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      "name: Existing CI\n\non: [push]\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n",
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.triggers).toEqual(
      expect.objectContaining({ pull_request: {}, push: { branches: ["main"] } }),
    );
  });

  it("preserves semicolons inside ESLint export strings", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "eslint.config.mjs"),
      'import defineConfig from "custom";\n\nexport default defineConfig({ ignores: ["dist;generated/**"] });\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["eslint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<[{ ignores: string[] }, { id: string }]>(
      await readFile(join(targetDirectory, "eslint.config.mjs"), "utf8"),
      {
        ...generatedConfigModules,
        custom: { default: (value: unknown): unknown => value },
      },
    );
    expect(config[0].ignores).toEqual(["dist;generated/**"]);
    expect(config[1].id).toBe("eslint-core");
  });

  it("does not mistake a rules token for the ESLint core config", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "eslint.config.mjs"),
      'export default [{ rules: { core: "off" } }];\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["eslint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{ rules: { core: string } }[]>(
      await readFile(join(targetDirectory, "eslint.config.mjs"), "utf8"),
    );
    expect(config[0]?.rules.core).toBe("off");
    expect(config[1]).toEqual({ id: "eslint-core" });
  });

  it("normalizes inline workflow triggers with comments", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      "name: Existing CI\n\non: push # keep\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n",
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.triggers).toEqual(
      expect.objectContaining({ pull_request: {}, push: { branches: ["main"] } }),
    );
  });

  it("normalizes inline workflow trigger maps", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      "name: Existing CI\n\non: { push: { branches: [develop] } }\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n",
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.triggers.push).toEqual({ branches: ["develop", "main"] });
  });

  it("merges generated steps into inline empty workflow steps", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      "name: Existing CI\n\non:\n  push:\n\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps: []\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n",
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.jobs.verify?.steps).toEqual(
      expect.arrayContaining([{ uses: "actions/checkout@v4" }]),
    );
    expect(workflow.jobs.build?.steps).toEqual([{ run: "echo build" }]);
  });

  it("deduplicates quoted workflow branches", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".github/workflows"), { recursive: true });
    await writeFile(
      join(targetDirectory, ".github/workflows/ci.yml"),
      'name: Existing CI\n\non:\n  push:\n    branches: ["main"] # keep\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo build\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["github-actions"]),
    });

    const workflow = parseWorkflow(
      await readFile(join(targetDirectory, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.triggers.push).toEqual({ branches: ["main"] });
  });

  it("preserves a top-level plugin beside nested plugins", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  overrides: [{ jsPlugins: [] }],\n});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "anti-slop"]),
    });

    const config = evaluateGeneratedModule<{
      jsPlugins: { name: string }[];
      overrides: { jsPlugins: unknown[] }[];
    }>(await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"));
    expect(config.jsPlugins.map(({ name }) => name)).toEqual(["anti-slop"]);
    expect(config.overrides[0]?.jsPlugins).toEqual([]);
  });

  it("reports a plugin source collision before writing", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  jsPlugins: [{ name: "anti-slop", specifier: "./custom.ts" }],\n});\n',
      "utf8",
    );

    await expect(
      mergeProject({
        targetDirectory,
        selection: createFeatureSelection(["oxlint", "anti-slop"]),
      }),
    ).rejects.toThrow("oxlint.config.ts.jsPlugins.anti-slop.specifier");
    await expect(readFile(join(targetDirectory, "package.json"), "utf8")).rejects.toThrow();
  });

  it("adds top-level ignore patterns beside nested settings", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  overrides: [{ ignorePatterns: ["custom/**"] }],\n});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{
      ignorePatterns: string[];
      overrides: { ignorePatterns: string[] }[];
    }>(await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"));
    expect(config.ignorePatterns).toEqual(["node_modules"]);
    expect(config.overrides[0]?.ignorePatterns).toEqual(["custom/**"]);
  });

  it("inserts configuration after comments containing braces", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  rules: { "no-alert": "warn" } // } keep\n});\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["oxlint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<{
      extends: { id: string }[];
      rules: Record<string, string>;
      ignorePatterns: string[];
    }>(await readFile(join(targetDirectory, "oxlint.config.ts"), "utf8"));
    expect(config.rules).toEqual({ "no-alert": "warn" });
    expect(config.extends.map(({ id }) => id)).toEqual(["ultracite-core"]);
    expect(config.ignorePatterns).toEqual(["node_modules"]);
  });

  it("preserves trailing comments in ESLint exports", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "eslint.config.mjs"),
      'import customConfig from "custom";\n\nexport default customConfig() // keep\n',
      "utf8",
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["eslint", "ultracite"]),
    });

    const config = evaluateGeneratedModule<[{ id: string }, { id: string }]>(
      await readFile(join(targetDirectory, "eslint.config.mjs"), "utf8"),
      {
        ...generatedConfigModules,
        custom: { default: (): { id: string } => ({ id: "custom" }) },
      },
    );
    expect(config.map(({ id }) => id)).toEqual(["custom", "eslint-core"]);
  });

  it("reports every conflicting managed path before writing files", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "package.json"),
      `${JSON.stringify({ name: "existing", version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(join(targetDirectory, "oxlint.config.ts"), "export default [];\n", "utf8");
    await writeFile(join(targetDirectory, "human-work.txt"), "keep me\n", "utf8");

    await expect(mergeProject({ targetDirectory, selection: minimumSelection })).rejects.toThrow(
      "oxlint.config.ts",
    );
    await expect(readFile(join(targetDirectory, "human-work.txt"), "utf8")).resolves.toBe(
      "keep me\n",
    );
    await expect(readFile(join(targetDirectory, "tsconfig.json"), "utf8")).rejects.toThrow();
  });

  it("refuses to merge through a symlinked managed file", async () => {
    const targetDirectory = await createTemporaryDirectory();
    const outsideDirectory = await createTemporaryDirectory();
    const outsideManifest = join(outsideDirectory, "manifest.json");
    await writeFile(outsideManifest, '{"owned":"outside"}\n', "utf8");
    await mkdir(join(targetDirectory, ".agent-stack"), { recursive: true });
    await symlink(outsideManifest, join(targetDirectory, ".agent-stack/manifest.json"));

    await expect(mergeProject({ targetDirectory, selection: minimumSelection })).rejects.toThrow(
      "Template path uses a symlink",
    );
    await expect(readFile(outsideManifest, "utf8")).resolves.toBe('{"owned":"outside"}\n');
  });

  it("refuses a merge target reached through a symlinked ancestor", async () => {
    const workspace = await createTemporaryDirectory();
    const outsideDirectory = await createTemporaryDirectory();
    const linkedParent = join(workspace, "linked-parent");
    const targetDirectory = join(linkedParent, "project");
    await symlink(outsideDirectory, linkedParent);
    await mkdir(targetDirectory);

    await expect(mergeProject({ targetDirectory, selection: minimumSelection })).rejects.toThrow(
      "Template path uses a symlinked ancestor",
    );
  });

  it("aborts before writing when a managed path is a directory", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, ".gitignore"));

    await expect(mergeProject({ targetDirectory, selection: minimumSelection })).rejects.toThrow();
    await expect(readFile(join(targetDirectory, "package.json"), "utf8")).rejects.toThrow();
  });
});

async function createTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "create-agent-stack-"));
  temporaryDirectories.push(directory);
  return directory;
}

const strictChecks = [
  "strict-types",
  "strict-lint",
  "typed-errors",
  "state-machine-testing",
] as const;

const exampleFiles = [
  "src/ids.ts",
  "src/ranking.ts",
  "src/poll.ts",
  "tests/ids.test.ts",
  "tests/result.test.ts",
  "tests/ranking.test.ts",
  "tests/poll.test.ts",
];

interface PackageContents {
  readonly scripts: Record<string, string>;
  readonly devDependencies: Record<string, string>;
}

describe("stricter checks", () => {
  it("adds the strict compiler options and ID starter for strict types only", async () => {
    const plain = await generate([]);
    const strict = await generate(["strict-types"]);

    const options = async (directory: string): Promise<Record<string, unknown>> =>
      (JSON.parse(await read(directory, "tsconfig.json")) as { compilerOptions: object })
        .compilerOptions as Record<string, unknown>;
    const added = {
      allowUnreachableCode: false,
      allowUnusedLabels: false,
      noFallthroughCasesInSwitch: true,
      noImplicitOverride: true,
      noImplicitReturns: true,
      noPropertyAccessFromIndexSignature: true,
      noUncheckedSideEffectImports: true,
    };
    expect(await options(strict.directory)).toEqual({
      ...(await options(plain.directory)),
      ...added,
    });
    expect(strict.files).toContain("src/ids.ts");
    expect(strict.files).not.toContain("tests/ids.test.ts");
    expect(plain.files).not.toContain("src/ids.ts");
  });

  it("adds tests for the ID and Result starters when Vitest is selected", async () => {
    const { files } = await generate(["strict-types", "typed-errors", "vitest"]);

    expect(files).toEqual(
      expect.arrayContaining([
        "src/ids.ts",
        "src/result.ts",
        "tests/ids.test.ts",
        "tests/result.test.ts",
      ]),
    );
  });

  it("configures type-aware strict linting on top of Oxlint", async () => {
    const { directory } = await generate(["strict-lint"]);

    const packageJson = await readPackage(directory);
    expect(packageJson.devDependencies).toMatchObject({
      oxlint: "^1.81.0",
      "oxlint-tsgolint": "^7.1.2000",
    });
    expect(await read(directory, "oxlint.strict.mjs")).toContain("typescript/no-floating-promises");
    expect(await read(directory, "oxlint.config.ts")).toBe(
      'import { defineConfig } from "oxlint";\nimport strict from "./oxlint.strict.mjs";\n\nexport default defineConfig({\n  extends: [strict],\n  options: { typeAware: true },\n});\n',
    );
  });

  it("appends the strict rules last with Ultracite and anti-slop, and keeps local plugins", async () => {
    const ultracite = await generate(["strict-lint", "anti-slop", "ultracite", "eslint"]);
    const vendored = await generate(["strict-lint", "anti-slop"]);

    expect(await read(ultracite.directory, "oxlint.config.ts")).toContain(
      "  extends: [core, antislop, strict],\n  ignorePatterns: core.ignorePatterns,\n  options: { typeAware: true },",
    );
    const vendoredConfig = await read(vendored.directory, "oxlint.config.ts");
    expect(vendoredConfig).toContain(
      '  extends: [strict],\n  jsPlugins: [\n    {\n      name: "anti-slop",\n      specifier: "./tools/oxlint/anti-slop/index.ts",\n    },\n  ],\n  options: { typeAware: true },\n',
    );
  });

  it("adds the poll starter and fast-check for state-machine testing", async () => {
    const { directory, files } = await generate(["state-machine-testing"]);

    expect(files).toEqual(expect.arrayContaining(["src/poll.ts", "tests/poll.test.ts"]));
    expect((await readPackage(directory)).devDependencies).toHaveProperty("fast-check");
  });

  it("adds the ranking starter for property-based testing", async () => {
    const { files } = await generate(["property-testing"]);

    expect(files).toEqual(expect.arrayContaining(["src/ranking.ts", "tests/ranking.test.ts"]));
  });

  it("describes only the selected checks in the generated README", async () => {
    const selected = await generate(["strict-types", "typed-errors"]);
    const plain = await generate(["vitest"]);

    const readme = await read(selected.directory, "README.md");
    expect(readme).toContain("## What the checks catch");
    expect(readme).toContain("src/ids.ts");
    expect(readme).toContain("src/result.ts");
    expect(readme).not.toContain("oxlint.strict.mjs");
    expect(await read(plain.directory, "README.md")).not.toContain("## What the checks catch");
  });

  it("generates the starters for a Bun vite-react project", async () => {
    const { directory, files } = await generate(
      [...strictChecks, "mutation-testing", "vite-react"],
      "bun",
    );

    expect(files).toEqual(
      expect.arrayContaining(["src/ids.ts", "src/result.ts", "src/poll.ts", "oxlint.strict.mjs"]),
    );
    const stryker = evaluateGeneratedModule<{ mutate: string[] }>(
      await read(directory, "stryker.config.mjs"),
    );
    expect(stryker.mutate).toEqual(["src/**/*.ts", "src/**/*.tsx", "!src/main.tsx"]);
    expect(await read(directory, "tests/index.test.ts")).toContain("counts a click");
    expect((await readPackage(directory)).devDependencies).toHaveProperty("jsdom");
  });

  it("sets the mutation threshold and tests the entry point only with mutation testing", async () => {
    const mutated = await generate(["mutation-testing"]);
    const plain = await generate(["vitest"]);

    const stryker = evaluateGeneratedModule<{ thresholds: object; mutate: string[] }>(
      await read(mutated.directory, "stryker.config.mjs"),
    );
    expect(stryker.thresholds).toEqual({ break: 60, high: 80, low: 60 });
    expect(stryker.mutate).toEqual(["src/**/*.ts"]);
    expect(await read(mutated.directory, "tests/index.test.ts")).toContain("process.argv");
    expect(await read(plain.directory, "tests/index.test.ts")).not.toContain("process.argv");
  });

  it.each(["pnpm", "bun"] as const)(
    "runs mutation as its own %s CI step and never as part of check",
    async (packageManager) => {
      const command = packageManager === "bun" ? "bun run mutation" : "pnpm mutation";
      const mutated = await generate(["mutation-testing", "github-actions"], packageManager);
      const plain = await generate(["vitest", "github-actions"], packageManager);

      const steps = async (directory: string): Promise<readonly object[]> =>
        parseWorkflow(await read(directory, ".github/workflows/ci.yml")).jobs.verify?.steps ?? [];
      const runs = (await steps(mutated.directory)).map((step) => JSON.stringify(step));
      expect(runs.indexOf(JSON.stringify({ run: command }))).toBeGreaterThan(
        runs.indexOf(JSON.stringify({ run: `${packageManager} check` })),
      );
      expect(await steps(plain.directory)).not.toContainEqual({ run: command });
      expect((await readPackage(mutated.directory)).scripts.check).not.toContain("mutation");
    },
  );
});

describe("merging stricter checks", () => {
  it("adds the check files but no example code or starter tests", async () => {
    const targetDirectory = await createTemporaryDirectory();

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection([...strictChecks, "property-testing"]),
    });

    await expect(read(targetDirectory, "src/result.ts")).resolves.toContain("matchError");
    await expect(read(targetDirectory, "oxlint.strict.mjs")).resolves.toContain("defineConfig");
    for (const path of exampleFiles) {
      await expect(read(targetDirectory, path)).rejects.toThrow();
    }
  });

  it.each([
    ["no options", "", {}],
    ["other options", "  options: { denyWarnings: true },\n", { denyWarnings: true }],
    ["type-aware already on", "  options: { typeAware: true },\n", {}],
  ])("merges strict linting into a config with %s", async (_name, options, kept) => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      `import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n${options}  rules: { "no-alert": "warn" },\n});\n`,
      "utf8",
    );
    const selection = createFeatureSelection(["strict-lint"]);

    await mergeProject({ targetDirectory, selection });

    const config = evaluateGeneratedModule<{ extends: object[]; options: object }>(
      await read(targetDirectory, "oxlint.config.ts"),
      { ...generatedConfigModules, "./oxlint.strict.mjs": { default: { id: "strict" } } },
    );
    expect(config.extends).toEqual([{ id: "strict" }]);
    expect(config.options).toEqual({ ...kept, typeAware: true });
    expect((await mergeProject({ targetDirectory, selection })).files).toEqual([]);
  });

  it("refuses to override disabled type-aware linting and writes nothing", async () => {
    const targetDirectory = await createTemporaryDirectory();
    const existing =
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  options: { typeAware: false },\n});\n';
    await writeFile(join(targetDirectory, "oxlint.config.ts"), existing, "utf8");

    await expect(
      mergeProject({ targetDirectory, selection: createFeatureSelection(["strict-lint"]) }),
    ).rejects.toThrow("oxlint.config.ts.options.typeAware");

    expect(await readdir(targetDirectory)).toEqual(["oxlint.config.ts"]);
    expect(await read(targetDirectory, "oxlint.config.ts")).toBe(existing);
  });
});

describe("merging into configs that cannot be read literally", () => {
  const lint = (before: string, body: string): string =>
    `import { defineConfig } from "oxlint";\n${before}\nexport default defineConfig(${body});\n`;

  it.each([
    ["shorthand options", "const options = { denyWarnings: true };", "{ options }", "options"],
    ["a spread that may supply options", "const base = {};", "{ ...base, rules: {} }", "options"],
    ["a spread after options", "const base = {};", "{ options: {}, ...base }", "options"],
    [
      "a spread holding nested options",
      "const ci = false;",
      '{\n  ...(ci ? { options: { denyWarnings: true } } : {}),\n  rules: { "no-alert": "warn" },\n}',
      "options",
    ],
    ["a spread call", "const preset = (a) => a;", "{ ...preset({ options: {} }) }", "options"],
    [
      "a shorthand typeAware",
      "const typeAware = false;",
      "{ options: { typeAware } }",
      "options.typeAware",
    ],
    [
      "a spread inside options",
      "const shared = { typeAware: false };",
      "{ options: { ...shared } }",
      "options.typeAware",
    ],
  ])("reports %s and writes nothing", async (_name, before, body, path) => {
    await expectConflict(
      "oxlint.config.ts",
      lint(before, body),
      ["strict-lint"],
      `oxlint.config.ts.${path}`,
    );
  });

  it.each([
    ["quoted keys", '{ "options": { "typeAware": true } }'],
    ["a spread before options", "{ ...{}, options: { typeAware: true } }"],
  ])("merges a config with %s", async (_name, body) => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(join(targetDirectory, "oxlint.config.ts"), lint("", body), "utf8");

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["strict-lint"]) });

    expect(await read(targetDirectory, "oxlint.config.ts")).toContain("typeAware");
  });

  it("reports an existing declaration of strict", async () => {
    await expectConflict(
      "oxlint.config.ts",
      lint('const strict = { rules: { eqeqeq: "error" } };', "{ extends: [strict] }"),
      ["strict-lint"],
      "oxlint.config.ts:import strict",
    );
  });

  const stryker = (thresholds: string): string =>
    `export default {\n  testRunner: "vitest",\n  ${thresholds}\n};\n`;

  it.each([
    ["adds a missing break", "thresholds: { high: 80, low: 60 },", 60],
    ["keeps a stricter break", "thresholds: { break: 75 },", 75],
    ["keeps a break of 60", "thresholds: { break: 60 }, // floor", 60],
    ["adds missing thresholds", "", 60],
  ])("%s", async (_name, thresholds, expected) => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(join(targetDirectory, "stryker.config.mjs"), stryker(thresholds), "utf8");
    const selection = createFeatureSelection(["mutation-testing"]);

    await mergeProject({ targetDirectory, selection });

    const config = evaluateGeneratedModule<{ thresholds: { break: number } }>(
      await read(targetDirectory, "stryker.config.mjs"),
    );
    expect(config.thresholds.break).toBe(expected);
    expect(await read(targetDirectory, "stryker.config.mjs")).not.toMatch(/^\s*break: 60$/m);
    expect((await mergeProject({ targetDirectory, selection })).files).toEqual([]);
  });

  it.each([
    ["a lower break", "thresholds: { break: 50 },", "thresholds.break"],
    ["a null break", "thresholds: { break: null },", "thresholds.break"],
    ["a spread in thresholds", "thresholds: { ...shared },", "thresholds.break"],
    ["shorthand thresholds", "thresholds,", "thresholds"],
    ["a spread that may supply thresholds", "...shared,", "thresholds"],
  ])("reports %s and writes nothing", async (_name, thresholds, path) => {
    await expectConflict(
      "stryker.config.mjs",
      stryker(thresholds),
      ["mutation-testing"],
      `stryker.config.mjs.${path}`,
    );
  });

  it("keeps edited starter files", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["typed-errors", "strict-lint"]),
    });
    const edited = ["src/result.ts", "oxlint.strict.mjs", "oxlint.strict.d.mts"];
    const contents = await Promise.all(
      edited.map(async (path) => {
        const content = `${await read(targetDirectory, path)}// mine\n`;
        await writeFile(join(targetDirectory, path), content, "utf8");
        return content;
      }),
    );

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["typed-errors", "strict-lint", "strict-types"]),
    });

    await expect(Promise.all(edited.map((path) => read(targetDirectory, path)))).resolves.toEqual(
      contents,
    );
  });

  it("reports a src/result.ts without matchError", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await mkdir(join(targetDirectory, "src"));
    await writeFile(join(targetDirectory, "src/result.ts"), "// matchError\nexport {};\n", "utf8");

    await expect(
      mergeProject({ targetDirectory, selection: createFeatureSelection(["typed-errors"]) }),
    ).rejects.toThrow("src/result.ts");
  });

  it("does not add jsdom when no example test is added", async () => {
    const targetDirectory = await createTemporaryDirectory();

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["mutation-testing", "vite-react"]),
    });

    expect((await readPackage(targetDirectory)).devDependencies).not.toHaveProperty("jsdom");
  });
});

describe("strict rules and the vendored plugin", () => {
  const strictOverrides = async (directory: string): Promise<unknown> =>
    evaluateGeneratedModule<{ overrides?: unknown }>(await read(directory, "oxlint.strict.mjs"))
      .overrides;
  const override = {
    files: ["tools/oxlint/anti-slop/**"],
    rules: { "typescript/switch-exhaustiveness-check": "off" },
  };

  it.each([
    { first: ["strict-lint", "anti-slop"], second: ["strict-lint"] },
    { first: ["anti-slop"], second: ["strict-lint"] },
    { first: ["strict-lint"], second: ["anti-slop"] },
  ] as const)(
    "turns off only the failing rule for the vendored folder: $first, then $second",
    async ({ first, second }) => {
      const { directory } = await generate(first);
      await mergeProject({
        targetDirectory: directory,
        selection: createFeatureSelection(second),
      });

      expect(await strictOverrides(directory)).toEqual([override]);
      expect(await read(directory, "oxlint.config.ts")).toContain("extends: [strict]");
    },
  );

  it("keeps the user's overrides when merging", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  overrides: [{ files: ["a/**"], rules: {} }],\n});\n',
      "utf8",
    );
    const selection = createFeatureSelection(["strict-lint", "anti-slop"]);

    await mergeProject({ targetDirectory, selection });

    const config = evaluateGeneratedModule<{ overrides: unknown }>(
      await read(targetDirectory, "oxlint.config.ts"),
      { ...generatedConfigModules, "./oxlint.strict.mjs": { default: {} } },
    );
    expect(config.overrides).toEqual([{ files: ["a/**"], rules: {} }]);
    expect((await mergeProject({ targetDirectory, selection })).files).toEqual([]);
  });
});

describe("merging into every way a config can be written", () => {
  const modules = {
    ...generatedConfigModules,
    "./oxlint.strict.mjs": { default: { id: "strict" }, other: { id: "other" } },
    x: { default: { strict: { id: "x" } } },
  };
  const oxlint = (body: string, before = ""): string =>
    `import { defineConfig } from "oxlint";\nimport custom from "custom";\n${before}\nexport default defineConfig(${body});\n`;
  const custom = { id: "custom-eslint" };
  const strict = { id: "strict" };

  // M stands for the member that is already there, `{ }` for the brackets around it.
  const forms = [
    "{}",
    "{ }",
    "{M}",
    "{ M }",
    "{ M, }",
    "{ /* a */ }",
    "{ /* a */ M }",
    "{ M /* z */ }",
    "{ M, /* z */ }",
    "{ M /* y *//* z */ }",
    "{ /* a\n   b */ M }",
    "{ M // z\n  }",
    "{ M, /* y */ // z\n  }",
    "{ // a\n    M,\n  }",
    "{\n    M\n  }",
    "{\n    M,\n  }",
    "{\n    M // z\n  }",
    "{\n    M, // z\n  }",
    "{\n    M, // z }\n    // ] \" ' `\n  }",
    "{\n    M /* z\n    y */\n  }",
    "{\n    // a, }\n  }",
    "{\n    /* a */ M,\n    /* z */ }",
    "{\n    M }",
  ];

  const sites = [
    {
      site: "the Oxlint config",
      path: "oxlint.config.ts",
      feature: "strict-lint",
      member: "rules: {}",
      existing: (form: string) => oxlint(form),
      expected: (kept: boolean) => ({
        ...(kept ? { rules: {} } : {}),
        extends: [strict],
        options: { typeAware: true },
      }),
    },
    {
      site: "options",
      path: "oxlint.config.ts",
      feature: "strict-lint",
      member: "denyWarnings: true",
      existing: (form: string) => oxlint(`{\n  options: ${form},\n}`),
      expected: (kept: boolean) => ({
        extends: [strict],
        options: { ...(kept ? { denyWarnings: true } : {}), typeAware: true },
      }),
    },
    {
      site: "extends",
      path: "oxlint.config.ts",
      feature: "strict-lint",
      member: "custom",
      existing: (form: string) =>
        oxlint(`{\n  extends: ${form.replace(/^\{/, "[").replace(/\}$/, "]")} // after\n}`),
      expected: (kept: boolean) => ({
        extends: [...(kept ? [custom] : []), strict],
        options: { typeAware: true },
      }),
    },
    {
      site: "thresholds",
      path: "stryker.config.mjs",
      feature: "mutation-testing",
      member: "high: 80",
      existing: (form: string) => `export default {\n  thresholds: ${form},\n};\n`,
      expected: (kept: boolean) => ({
        thresholds: { break: 60, ...(kept ? { high: 80 } : {}) },
        testRunner: "vitest",
      }),
    },
    {
      site: "the Stryker config",
      path: "stryker.config.mjs",
      feature: "mutation-testing",
      member: "concurrency: 2",
      existing: (form: string) => `export default ${form};\n`,
      expected: (kept: boolean) => ({
        ...(kept ? { concurrency: 2 } : {}),
        thresholds: { break: 60, high: 80, low: 60 },
        testRunner: "vitest",
      }),
    },
  ] as const;

  const mergeTwice = async (
    path: string,
    existing: string,
    feature: "strict-lint" | "mutation-testing",
  ): Promise<string> => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(join(targetDirectory, path), existing, "utf8");
    const selection = createFeatureSelection([feature]);

    await mergeProject({ targetDirectory, selection });
    const merged = await read(targetDirectory, path);
    expect((await mergeProject({ targetDirectory, selection })).files).toEqual([]);
    return merged;
  };
  // Strings are matched too, so that a glob such as "src/**/*.ts" is not read as a comment.
  const comments = (content: string): readonly string[] =>
    (content.match(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(["'`])(?:\\.|(?!\1)[\s\S])*\1/g) ?? []).filter(
      (token) => token.startsWith("/"),
    );

  it.each(
    sites.flatMap((site) =>
      forms.flatMap((form) =>
        ["\n", "\r\n"].map((lineEnd) => ({
          ...site,
          name: `${site.site} written as ${JSON.stringify(form.replaceAll("\n", lineEnd))}`,
          form,
          lineEnd,
        })),
      ),
    ),
  )("$name", async ({ path, feature, member, existing, expected, form, lineEnd }) => {
    const content = existing(form.replace("M", member)).replaceAll("\n", lineEnd);

    const merged = await mergeTwice(path, content, feature);

    expect(evaluateGeneratedModule(merged, modules)).toMatchObject(expected(form.includes("M")));
    expect(comments(merged)).toEqual(comments(content));
    if (lineEnd === "\r\n") expect(merged).not.toMatch(/(?<!\r)\n/);
  });

  it("keeps the layout of the object it adds to", async () => {
    const thresholds = (form: string): string => `  thresholds: ${form},\n`;
    const merge = (form: string): Promise<string> =>
      mergeTwice(
        "stryker.config.mjs",
        `export default {\n${thresholds(form)}};\n`,
        "mutation-testing",
      );

    expect(await merge("{\n    high: 80, // our target\n  }")).toContain(
      thresholds("{\n    break: 60,\n    high: 80, // our target\n  }"),
    );
    expect(await merge("{ high: 80 }")).toContain(thresholds("{ break: 60, high: 80 }"));
    expect(
      await mergeTwice(
        "oxlint.config.ts",
        oxlint("{\n  options: { denyWarnings: true },\n}"),
        "strict-lint",
      ),
    ).toContain("  options: { denyWarnings: true, typeAware: true },\n");
  });

  it.each([
    ["a trailing block comment", 'import custom from "custom"; /* keep */'],
    ["a trailing line comment", 'import custom from "custom" // keep'],
    ["a comment inside", 'import /* keep */ custom from "custom";'],
    ["two on one line", 'import custom from "custom"; import x from "x";'],
    ["several lines", 'import {\n  default as custom, // keep\n} from "custom";'],
    ["no spaces", 'import{default as custom}from"custom";'],
    ["one in a comment", '/*\nimport strict from "x";\n*/ import custom from "custom";'],
    ["one in a string", 'import custom from "custom";\nconst a = `\nimport strict from "x";\n`;'],
    [
      "an alias",
      'import custom from "custom";\nimport rules from "./oxlint.strict.mjs"; /* keep */',
    ],
    [
      "only a named import of the strict rules",
      'import custom from "custom";\nimport { other } from "./oxlint.strict.mjs";',
    ],
  ])("merges imports written with %s", async (_name, imports) => {
    const existing = `import { defineConfig } from "oxlint";\n${imports}\nexport default defineConfig({ extends: [custom] });\n`;
    for (const content of [existing, existing.replaceAll("\n", "\r\n")]) {
      const merged = await mergeTwice("oxlint.config.ts", content, "strict-lint");

      expect(evaluateGeneratedModule(merged, modules)).toMatchObject({ extends: [custom, strict] });
      expect(comments(merged)).toEqual(comments(content));
    }
  });

  it("merges a plain object repeatedly with CRLF line endings", async () => {
    const merged = await mergeTwice(
      "oxlint.config.ts",
      "// mine\r\nexport default {\r\n  rules: {},\r\n};\r\n",
      "strict-lint",
    );

    expect(merged).not.toContain("defineConfig");
    expect(evaluateGeneratedModule(merged, modules)).toMatchObject({ extends: [strict] });
  });

  it("edits the exported config, not another one", async () => {
    const merged = await mergeTwice(
      "oxlint.config.ts",
      oxlint("{ extends: [base] }", "const base = defineConfig({ rules: {} });"),
      "strict-lint",
    );

    expect(evaluateGeneratedModule(merged, modules)).toEqual({
      extends: [{ rules: {} }, strict],
      options: { typeAware: true },
    });
  });

  it.each([
    ["a later declarator", "const a = {}, strict = { rules: {} };"],
    ["a later declarator without a semicolon", "const a = {},\n  strict = {}\nconst b = 1"],
    ["a destructured name after a default", "const { a = 1, strict } = {};"],
    ["a renamed destructured name", "const { a: strict = 1 } = {};"],
    ["a nested destructured name", "const { a: [, { ...strict }] } = { a: [1, {}] };"],
    ["a destructured name on its own line", "export const {\n  strict, // mine\n} = {};"],
    ["a declarator after a function", "const a = function () {}, strict = {};"],
    ["a generator", "function* strict() {}"],
    ["a class", "class strict {}"],
    ["a commented declaration", "const /* mine */ strict = {};"],
    ["a type import", 'import type strict from "./oxlint.strict.mjs";'],
    ["a named import of the same file", 'import { strict } from "./oxlint.strict.mjs";'],
  ])("reports strict declared by %s", async (_name, before) => {
    await expectConflict(
      "oxlint.config.ts",
      oxlint("{ rules: {} }", before),
      ["strict-lint"],
      "oxlint.config.ts:import strict",
    );
  });

  it.each([
    ["a destructured key", 'import x from "x";\nconst { strict: base } = x;'],
    ["a destructured quoted key", 'import x from "x";\nconst { "strict": base } = x;'],
    ["a default value", "const y = 1;\nconst { a = y ? 1 : y, b = { strict: 1 } } = {};"],
    ["a property", "const a = { strict: true }, b = [a.strict];"],
    ["a local variable", "const f = () => { const strict = 1; return strict; };"],
    ["a comment", "// const strict = 1;\nconst a = 1; /* , strict = 2 */"],
    ["a string and a regex", "const a = 'const strict = 1', b = /[/\"], strict = /;"],
  ])("does not mistake %s for a declaration of strict", async (_name, before) => {
    const merged = await mergeTwice(
      "oxlint.config.ts",
      oxlint("{ rules: {} }", before),
      "strict-lint",
    );

    expect(evaluateGeneratedModule(merged, modules)).toMatchObject({ extends: [strict] });
  });

  it.each([
    ["an extends method", "{ extends() {} }", "oxlint.config.ts.extends"],
    ["a computed extends", "{ extends: [custom].concat([]) }", "oxlint.config.ts.extends"],
    ["computed options", "{ options: { a: {} }.a }", "oxlint.config.ts.options"],
    ["a disabled typeAware", "{ options: { typeAware: /* c */ false } }", "options.typeAware"],
    ["a config behind a call", "Object.assign({}, {})", "oxlint.config.ts"],
  ])("reports %s and writes nothing", async (_name, body, conflict) => {
    await expectConflict("oxlint.config.ts", oxlint(body), ["strict-lint"], conflict);
  });

  it("reports a config whose brackets it cannot match", async () => {
    await expectConflict(
      "oxlint.config.ts",
      oxlint("{ settings: { a: [} ] }"),
      ["strict-lint"],
      "oxlint.config.ts",
    );
  });

  it.each([
    ["export /* a */ default custom /* b */; // c", 1],
    ["export default custom()\n  .concat([]) // c", 1],
    ["export default [custom /* a */].concat([]); // c", 1],
  ])("keeps the text of an ESLint config: %s", async (exported, kept) => {
    const targetDirectory = await createTemporaryDirectory();
    const existing = `import custom from "custom";\n${exported}\n`;
    await writeFile(join(targetDirectory, "eslint.config.mjs"), existing, "utf8");

    await mergeProject({
      targetDirectory,
      selection: createFeatureSelection(["eslint", "ultracite"]),
    });

    const merged = await read(targetDirectory, "eslint.config.mjs");
    const config = evaluateGeneratedModule<unknown[]>(merged, {
      ...modules,
      custom: { default: () => [custom] },
    });
    expect(config).toHaveLength(kept + 1);
    expect(config.at(-1)).toEqual({ id: "eslint-core" });
    expect(comments(merged)).toEqual(comments(existing));
  });

  it.each([
    ["{ typeAware: /* c */ true }", "oxlint.config.ts", "strict-lint"],
    ["{ /* c */ 'typeAware' /* d */ : true, }", "oxlint.config.ts", "strict-lint"],
    ["{ break: /* c */ 70 }", "stryker.config.mjs", "mutation-testing"],
    ["{\n    break: 70 // c\n  }", "stryker.config.mjs", "mutation-testing"],
  ] as const)("leaves %s as it is", async (form, path, feature) => {
    const existing =
      path === "oxlint.config.ts"
        ? oxlint(`{ options: ${form} }`)
        : `export default { thresholds: ${form} };\n`;

    expect(await mergeTwice(path, existing, feature)).toContain(form);
  });

  it("reports a break it cannot read", async () => {
    await expectConflict(
      "stryker.config.mjs",
      "export default { thresholds: { break: 60 /* c */ - 50 } };\n",
      ["mutation-testing"],
      "stryker.config.mjs.thresholds.break",
    );
  });
});

/** The keys of every object literal in a module, in source order. */
function objectKeys(content: string): readonly (readonly string[])[] {
  const collect = (node: typescript.Node): readonly (readonly string[])[] => {
    const children: typescript.Node[] = [];
    typescript.forEachChild(node, (child) => {
      children.push(child);
    });
    const own = typescript.isObjectLiteralExpression(node)
      ? [
          node.properties.flatMap(({ name }) =>
            name !== undefined &&
            (typescript.isIdentifier(name) || typescript.isStringLiteral(name))
              ? [name.text]
              : [],
          ),
        ]
      : [];
    return [...own, ...children.flatMap(collect)];
  };
  return collect(
    typescript.createSourceFile("config.ts", content, typescript.ScriptTarget.Latest, true),
  );
}

function expectSortedKeys(content: string): void {
  const keys = objectKeys(content);
  expect(keys.length).toBeGreaterThan(0);
  expect(keys).toEqual(keys.map((names) => [...names].sort()));
}

describe("configs that Ultracite's sort-keys rule accepts", () => {
  const configs = async (directory: string): Promise<readonly string[]> => {
    const paths = (await readdir(directory)).filter((path) =>
      /^(?:oxlint\.config\.ts|oxlint\.strict\.mjs|stryker\.config\.mjs)$/.test(path),
    );
    return Promise.all(paths.map((path) => read(directory, path)));
  };

  it.each([
    [["strict-lint", "ultracite"]],
    [["strict-lint", "anti-slop"]],
    [["strict-lint", "anti-slop", "ultracite", "mutation-testing"]],
  ] as const)("generates sorted keys for %j", async (features) => {
    const { directory } = await generate(features);

    (await configs(directory)).forEach(expectSortedKeys);
  });

  it.each([
    [["strict-lint"], ["ultracite"]],
    [["ultracite"], ["strict-lint"]],
    [["oxlint"], ["strict-lint", "ultracite"]],
    [["strict-lint", "anti-slop"], ["ultracite"]],
    [["anti-slop"], ["ultracite", "strict-lint"]],
    [
      ["ultracite", "anti-slop"],
      ["strict-lint", "mutation-testing"],
    ],
  ] as const)("keeps keys sorted when %j is merged with %j", async (first, second) => {
    const { directory } = await generate(first);
    const selection = createFeatureSelection(second);

    await mergeProject({ targetDirectory: directory, selection });

    (await configs(directory)).forEach(expectSortedKeys);
    expect((await mergeProject({ targetDirectory: directory, selection })).files).toEqual([]);
  });

  it("keeps the strict rules last when another preset is added after them", async () => {
    const { directory } = await generate(["strict-lint"]);

    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["ultracite", "anti-slop"]),
    });

    expect(await read(directory, "oxlint.config.ts")).toContain(
      "extends: [core, antislop, strict],",
    );
  });

  it("puts a new key in its place without moving the comments around it", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "oxlint.config.ts"),
      'import { defineConfig } from "oxlint";\n\nexport default defineConfig({\n  // presets\n  extends: [], /* none */ // yet\n  // our rules\n  rules: {},\n});\n',
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["strict-lint"]) });

    expect(await read(targetDirectory, "oxlint.config.ts")).toContain(
      "  // presets\n  extends: [strict], /* none */ // yet\n  options: { typeAware: true },\n  // our rules\n  rules: {},\n",
    );
  });

  it("lints its own config files when ESLint limits what Oxlint reads", async () => {
    const { directory } = await generate(["strict-lint", "eslint"]);

    expect((await readPackage(directory)).scripts.lint).toContain(
      "oxlint src oxlint.config.ts oxlint.strict.mjs oxlint.strict.d.mts",
    );
  });
});

describe("merging configs with nested template literals", () => {
  const vitest = (body: string): string =>
    `import { defineConfig } from "vitest/config";\n\nconst sha = "abc";\n\nexport default defineConfig(${body});\n`;
  const include = ["src/**/*.test.ts", "tests/**/*.test.ts"];

  it.each([
    {
      name: "a define before the test object",
      path: "vitest.config.ts",
      features: ["vitest"],
      existing: vitest(
        '{\n  define: { __VERSION__: `"1.0.0${sha ? `+${sha}` : ""}"` },\n  test: {\n    globals: true,\n    include: ["src/**/*.test.ts"],\n  },\n}',
      ),
      expected: { define: { __VERSION__: '"1.0.0+abc"' }, test: { globals: true, include } },
    },
    {
      name: "a test name",
      path: "vitest.config.ts",
      features: ["vitest"],
      existing: vitest('{ test: { name: `unit${sha ? `-${sha}` : ""}`, globals: true } }'),
      expected: {
        test: { name: "unit-abc", globals: true, include: ["tests/**/*.test.ts"] },
      },
    },
    {
      name: "a function inside a template",
      path: "vitest.config.ts",
      features: ["vitest"],
      existing: vitest('{ define: { x: `[${[sha].map((k) => `"${k}"`).join(",")}]` } }'),
      expected: { define: { x: '["abc"]' }, test: { include: ["tests/**/*.test.ts"] } },
    },
    {
      name: "Oxlint ignore patterns",
      path: "oxlint.config.ts",
      features: ["strict-lint"],
      existing:
        'import { defineConfig } from "oxlint";\nconst pkg = "a";\nexport default defineConfig({ ignorePatterns: [`packages/${pkg ? `${pkg}/` : ""}dist/**`] });\n',
      expected: { extends: [{ id: "strict" }], ignorePatterns: ["packages/a/dist/**"] },
    },
    {
      name: "a Stryker reporter before mutate",
      path: "stryker.config.mjs",
      features: ["mutation-testing"],
      existing:
        'const pkg = "a";\nexport default {\n  htmlReporter: { fileName: `reports/${pkg ? `${pkg}/` : ""}index.html` },\n  mutate: ["lib/**"],\n};\n',
      expected: {
        htmlReporter: { fileName: "reports/a/index.html" },
        mutate: ["lib/**", "src/**/*.ts"],
        thresholds: { break: 60, high: 80, low: 60 },
      },
    },
    {
      name: "a Stryker mutate entry",
      path: "stryker.config.mjs",
      features: ["mutation-testing"],
      existing:
        'const pkg = "a";\nexport default { mutate: [`packages/${pkg ? `${pkg}/` : ""}src/**/*.ts`] };\n',
      expected: {
        mutate: ["packages/a/src/**/*.ts", "src/**/*.ts"],
        thresholds: { break: 60, high: 80, low: 60 },
      },
    },
    {
      name: "a bracket in a regex after a comment",
      path: "oxlint.config.ts",
      features: ["strict-lint"],
      existing:
        'import { defineConfig } from "oxlint";\nexport default defineConfig({ settings: { a: /* c */ /[}"]/ } });\n',
      expected: { extends: [{ id: "strict" }], options: { typeAware: true } },
    },
  ] as const)("merges $name", async ({ path, features, existing, expected }) => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(join(targetDirectory, path), existing, "utf8");
    const selection = createFeatureSelection(features);

    await mergeProject({ targetDirectory, selection });

    const merged = await read(targetDirectory, path);
    expect(
      evaluateGeneratedModule(merged, {
        ...generatedConfigModules,
        "./oxlint.strict.mjs": { default: { id: "strict" } },
      }),
    ).toMatchObject(expected);
    expect((await mergeProject({ targetDirectory, selection })).files).toEqual([]);
  });

  it.each([
    ["an export that chooses between configs", "sha ? defineConfig({}) : defineConfig({})"],
    ["a shorthand test", "defineConfig({ test })"],
  ])("reports %s and writes nothing", async (_name, exported) => {
    await expectConflict(
      "vitest.config.ts",
      `import { defineConfig } from "vitest/config";\nconst sha = 1;\nconst test = {};\nexport default ${exported};\n`,
      ["vitest"],
      "vitest.config.ts:test",
    );
  });
});

describe("mutation testing in an existing workflow", () => {
  const workflowPath = ".github/workflows/ci.yml";
  const steps = async (directory: string): Promise<readonly object[]> =>
    parseWorkflow(await read(directory, workflowPath)).jobs.verify?.steps ?? [];

  it.each(
    (["pnpm", "bun"] as const).flatMap((packageManager) =>
      (
        [
          [["vitest", "github-actions"], ["mutation-testing"]],
          [["mutation-testing"], ["github-actions"]],
          [["gitleaks", "dependency-audit"], ["mutation-testing"]],
        ] as const
      ).map(([first, second]) => ({ packageManager, first, second })),
    ),
  )("adds one $packageManager step for $first, then $second", async (scenario) => {
    const { directory } = await generate(scenario.first, scenario.packageManager);
    const selection = createFeatureSelection(scenario.second, scenario.packageManager);
    const run = scenario.packageManager === "bun" ? "bun run mutation" : "pnpm mutation";

    await mergeProject({ targetDirectory: directory, selection });

    const names = (await steps(directory)).map((step) => JSON.stringify(step));
    expect(names.filter((step) => step === JSON.stringify({ run }))).toHaveLength(1);
    expect(names.indexOf(JSON.stringify({ run }))).toBeGreaterThan(
      names.indexOf(JSON.stringify({ run: `${scenario.packageManager} check` })),
    );
    expect(await read(directory, workflowPath)).not.toMatch(/\n\s*\n\s+- /);
    expect((await mergeProject({ targetDirectory: directory, selection })).files).toEqual([]);
  });

  it("uses the package manager of the project, not the default one", async () => {
    const { directory } = await generate(["github-actions"], "bun");

    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["mutation-testing"]),
    });

    expect(await steps(directory)).toContainEqual({ run: "bun run mutation" });
  });

  const edited = async (edit: (content: string) => string): Promise<string> => {
    const { directory } = await generate(["github-actions"]);
    const content = edit(await read(directory, workflowPath));
    await writeFile(join(directory, workflowPath), content, "utf8");
    return directory;
  };
  const mutation = createFeatureSelection(["mutation-testing"]);

  it.each([
    [
      "a named step",
      (yaml: string) => `${yaml}      - name: Mutation\n        run: pnpm run mutation\n`,
    ],
    ["a script of commands", (yaml: string) => `${yaml}      - run: |\n          pnpm mutation\n`],
  ])("leaves a workflow with %s as it is", async (_name, edit) => {
    const directory = await edited(edit);
    const existing = await read(directory, workflowPath);

    await mergeProject({ targetDirectory: directory, selection: mutation });

    expect(await read(directory, workflowPath)).toBe(existing);
  });

  it("only adds its own step to an edited workflow", async () => {
    const directory = await edited(
      (yaml) =>
        `${yaml.replace("checkout@v4", "checkout@v5").replace(/^ {6}/gm, "    ")}\n  # release\n  publish:\n    runs-on: ubuntu-latest\n    steps:\n    - run: echo publish # pnpm mutation\n`,
    );
    const existing = await read(directory, workflowPath);

    await mergeProject({ targetDirectory: directory, selection: mutation });

    expect(await read(directory, workflowPath)).toBe(
      existing.replace(
        "    - run: pnpm check\n",
        "    - run: pnpm check\n    - run: pnpm mutation\n",
      ),
    );
  });

  it.each([
    "- name: pnpm mutation later\n        run: echo no",
    "- run: echo no\n        name: stryker run",
  ])("adds the step when only a step name mentions the command: %j", async (step) => {
    const directory = await edited((yaml) => `${yaml}      ${step}\n`);

    await mergeProject({ targetDirectory: directory, selection: mutation });

    expect(await steps(directory)).toContainEqual({ run: "pnpm mutation" });
  });

  it.each([
    ["no verify job", (yaml: string) => yaml.replace("verify:", "test:")],
    [
      "inline steps",
      (yaml: string) => yaml.replace(/steps:\n[\s\S]*/, "steps: [{ run: pnpm check }]\n"),
    ],
    ["a reusable workflow", (yaml: string) => yaml.replace(/runs-on:[\s\S]*/, "uses: ./a.yml\n")],
  ])("reports a workflow with %s and writes nothing", async (_name, edit) => {
    const directory = await edited(edit);
    const files = await readdir(directory);
    const existing = await read(directory, workflowPath);

    await expect(mergeProject({ targetDirectory: directory, selection: mutation })).rejects.toThrow(
      ".github/workflows/ci.yml:jobs.verify.steps",
    );

    expect(await readdir(directory)).toEqual(files);
    expect(await read(directory, workflowPath)).toBe(existing);
  });

  it("reports a workflow that is gone and writes nothing", async () => {
    const { directory } = await generate(["github-actions"]);
    await rm(join(directory, workflowPath));

    await expect(mergeProject({ targetDirectory: directory, selection: mutation })).rejects.toThrow(
      ".github/workflows/ci.yml",
    );
    expect(await readdir(directory)).not.toContain("stryker.config.mjs");
  });
});

describe("merging package.json", () => {
  const packageJson = (contents: object): string => `${JSON.stringify(contents, null, 2)}\n`;

  it.each([
    ["oxlint", "1.50.0", "devDependencies"],
    ["oxlint", "~1.50.0", "dependencies"],
    // Allows a new enough version, but a lockfile can hold an older one.
    ["oxlint", "^1.50.0", "devDependencies"],
    ["oxlint", "catalog:", "devDependencies"],
    ["oxlint-tsgolint", "^0.11.0", "devDependencies"],
  ])("reports %s %s in %s for strict linting", async (name, version, section) => {
    await expectConflict(
      "package.json",
      packageJson({ name: "existing", [section]: { [name]: version } }),
      ["strict-lint"],
      `package.json.${section}.${name}: strict-lint needs`,
    );
  });

  it.each(["^1.51.0", "1.100.0", ">=1.60 <2", "latest"])(
    "keeps oxlint %s for strict linting",
    async (oxlint) => {
      const targetDirectory = await createTemporaryDirectory();
      await writeFile(
        join(targetDirectory, "package.json"),
        packageJson({ devDependencies: { oxlint } }),
        "utf8",
      );

      await mergeProject({ targetDirectory, selection: createFeatureSelection(["strict-lint"]) });

      expect((await readPackage(targetDirectory)).devDependencies).toMatchObject({ oxlint });
    },
  );

  it("does not ask for a newer Oxlint without strict linting", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(
      join(targetDirectory, "package.json"),
      packageJson({ devDependencies: { oxlint: "1.50.0" } }),
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["oxlint"]) });

    expect((await readPackage(targetDirectory)).devDependencies["oxlint"]).toBe("1.50.0");
  });

  it("does not add empty dependencies, which pnpm refuses to install", async () => {
    const { directory } = await generate(["oxlint"]);

    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["ultracite"]),
    });

    expect(await readPackage(directory)).not.toHaveProperty("dependencies");
  });
});

describe("scripts of an existing project", () => {
  const writePackage = (directory: string, contents: object): Promise<void> =>
    writeFile(join(directory, "package.json"), `${JSON.stringify(contents, null, 2)}\n`, "utf8");
  const mergeScripts = async (
    scripts: Record<string, string>,
    features: readonly OptionalFeatureId[],
  ): Promise<{ readonly scripts: Record<string, string>; readonly notices: readonly string[] }> => {
    const targetDirectory = await createTemporaryDirectory();
    await writePackage(targetDirectory, { name: "existing", scripts });
    const selection = createFeatureSelection(features);

    const { notices } = await mergeProject({ targetDirectory, selection });
    const merged = await readPackage(targetDirectory);
    const repeated = await mergeProject({ targetDirectory, selection });

    expect(merged.scripts).toMatchObject(scripts);
    expect(repeated.files).toEqual([]);
    expect(repeated.notices).toEqual(notices);
    return { scripts: merged.scripts, notices };
  };

  it.each(["pnpm", "bun"] as const)(
    "replaces the scripts it generated with those of every %s feature",
    async (packageManager) => {
      const all = ["vitest", "eslint", "strict-lint", "oxfmt", "mutation-testing"] as const;
      const { directory } = await generate(["vitest"], packageManager);

      for (const feature of all) {
        // The recorded package manager counts, not the default one.
        const selection = createFeatureSelection([feature]);
        const { notices } = await mergeProject({ targetDirectory: directory, selection });
        expect(notices).toEqual([]);
        expect((await mergeProject({ targetDirectory: directory, selection })).files).toEqual([]);
      }

      const whole = await generate(all, packageManager);
      expect((await readPackage(directory)).scripts).toEqual(
        (await readPackage(whole.directory)).scripts,
      );
    },
  );

  it("does not lint a tests folder that a merge leaves out", async () => {
    const { directory } = await generate(["eslint"]);
    const vitest = { targetDirectory: directory, selection: createFeatureSelection(["vitest"]) };

    await mergeProject(vitest);
    const { scripts } = await readPackage(directory);
    expect(scripts["lint"]).toBe("eslint --no-error-on-unmatched-pattern src tests");

    await mkdir(join(directory, "tests"));
    expect((await mergeProject(vitest)).files).toEqual([]);
    await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["oxlint"]),
    });
    expect((await readPackage(directory)).scripts["lint"]).toBe(
      "oxlint src tests && eslint src tests",
    );
  });

  it("keeps an edited script and names what it does not run", async () => {
    const { directory } = await generate(["vitest"]);
    const contents = await readPackage(directory);
    const check = `${contents.scripts["check"]} && echo done`;
    await writePackage(directory, { ...contents, scripts: { ...contents.scripts, check } });

    const { notices } = await mergeProject({
      targetDirectory: directory,
      selection: createFeatureSelection(["strict-lint"]),
    });

    expect((await readPackage(directory)).scripts).toMatchObject({ check, lint: "oxlint ." });
    expect(notices).toEqual([
      'package.json: the kept script "check" does not run Oxlint. Add "pnpm lint" to it.',
    ]);
  });

  it("does not take over a script without a manifest that says who wrote it", async () => {
    const { scripts, notices } = await mergeScripts({ check: "pnpm typecheck" }, ["oxfmt"]);

    expect(scripts["check"]).toBe("pnpm typecheck");
    expect(notices).toEqual([
      'package.json: the kept script "check" does not run Oxfmt. Add "pnpm format:check" to it.',
    ]);
  });

  it("names the script that lacks the linter, not the generated one that calls it", async () => {
    const { scripts, notices } = await mergeScripts({ test: "jest", lint: "eslint ." }, [
      "strict-lint",
    ]);

    expect(scripts["check"]).toBe("pnpm lint && pnpm typecheck");
    expect(notices).toEqual([
      'package.json: the kept script "lint" does not run Oxlint. Add "oxlint ." to it.',
    ]);
  });

  it("asks for the tool itself when neither check nor lint runs it", async () => {
    const { notices } = await mergeScripts({ check: "tsc --noEmit", lint: "eslint ." }, ["oxlint"]);

    expect(notices).toEqual([
      'package.json: the kept script "check" does not run Oxlint. Add "oxlint ." to it.',
    ]);
  });

  it("names a kept mutation script that does not run Stryker", async () => {
    const { notices } = await mergeScripts({ mutation: "echo later" }, ["mutation-testing"]);

    expect(notices).toEqual([
      'package.json: the kept script "mutation" does not run Stryker. Add "stryker run" to it.',
    ]);
  });

  it.each([
    "oxlint .",
    "oxlint",
    "oxlint --deny-warnings src tests",
    "NODE_ENV=test oxlint --max-warnings 0 .",
    "cross-env CI=1 npx --no-install oxlint .",
    "pnpm exec oxlint .",
    "bunx oxlint .",
    "node_modules/.bin/oxlint './src'",
    "echo 'a && b' && oxlint . --format=github",
    "echo start; oxlint .",
    "pnpm run quality",
    "bun run quality",
    "npm run quality -- --quiet",
    "npm run quality --if-present",
    "yarn quality",
  ])("sees that %j runs Oxlint", async (lint) => {
    const { notices } = await mergeScripts(
      { check: "pnpm all && pnpm typecheck", all: lint, quality: "pnpm deep", deep: "oxlint ." },
      ["oxlint"],
    );

    expect(notices).toEqual([]);
  });

  it.each([
    "echo oxlint .",
    "echo ok # && oxlint .",
    "echo 'x && oxlint .'",
    "oxlint . || true",
    "oxlint . | tee log",
    "oxlint . ; echo done",
    "oxlint . & pnpm typecheck",
    "(oxlint .)",
    "echo $(oxlint .)",
    "cd packages/a && oxlint .",
    "exit 0 && oxlint .",
    "oxlint packages/a",
    "oxlint -c other.json .",
    "oxlint --config=other.json",
    "oxlint --version",
    "pnpm --filter other quality",
    "pnpm all",
    "pnpm missing",
    "npm quality",
    "npm run quality --workspaces",
    "npm run quality -ws",
    "npm run quality --workspace=a",
    "npm run quality -w packages/a",
    "npm run quality --prefix web -- --quiet",
    "npm run quality -C web",
    "run-s quality",
    "",
  ])("reports %j, which may not run Oxlint", async (lint) => {
    const { notices } = await mergeScripts(
      { check: "pnpm all && pnpm typecheck", all: lint, quality: "oxlint ." },
      ["oxlint"],
    );

    expect(notices).toEqual([
      'package.json: the kept script "check" does not run Oxlint. Add "pnpm lint" to it.',
    ]);
  });

  it.each([
    ["oxfmt", "oxfmt --check .", "oxfmt ."],
    ["eslint", "eslint --max-warnings 0 .", "eslint --config other.mjs ."],
    ["strict-types", "tsc -p tsconfig.json", "tsc -p tsconfig.build.json"],
    ["vitest", "vitest --coverage", "vitest run tests/unit"],
    ["vitest", "bun run test", "bun test"],
  ] as const)("tells for %s that %j runs it and %j may not", async (feature, runs, other) => {
    const rest = "tsc --noEmit";
    const covered = await mergeScripts({ check: `${rest} && ${runs}` }, [feature]);
    const uncovered = await mergeScripts(
      { check: feature === "strict-types" ? other : `${rest} && ${other}` },
      [feature],
    );

    expect(covered.notices).toEqual([]);
    expect(uncovered.notices).toHaveLength(1);
  });

  it.each([
    ["oxfmt", "oxfmt --check --threads=2 .", 0],
    ["oxfmt", "oxfmt --check --list-different .", 1],
    ["oxlint", "oxlint -D all --format github --quiet .", 0],
    ["oxlint", "oxlint -Aall .", 1],
    ["oxlint", "oxlint -W typescript/no-floating-promises .", 1],
    ["oxlint", "oxlint --type-check-only .", 1],
    ["oxlint", "oxlint --suppress-all .", 1],
    ["oxlint", "oxlint --no-error-on-unmatched-pattern nothing .", 1],
    ["oxlint", "oxlint --an-option-of-tomorrow .", 1],
    ["eslint", "eslint --cache --max-warnings=0 .", 0],
    ["eslint", "eslint --rule 'eqeqeq: off' .", 1],
    ["eslint", "eslint --suppress-all .", 1],
    ["strict-types", "tsc --noEmit --incremental", 0],
    ["strict-types", "tsc --noEmit --noResolve", 1],
    ["vite-react", "vite build --outDir out", 0],
    ["vite-react", "vite build --ssr", 1],
    ["vitest", "vitest --run --reporter=dot", 0],
    ["vitest", "vitest --run=false", 1],
    ["vitest", "vitest --standalone", 1],
    ["vitest", "vitest --mergeReports", 1],
    ["vitest", "vitest run --typecheck.only", 1],
    ["vitest", "vitest run --update", 1],
  ] as const)(
    "takes only options known to be harmless: %s with %j",
    async (feature, run, count) => {
      const rest = feature === "strict-types" ? "" : "tsc --noEmit && ";
      const { notices } = await mergeScripts({ check: `${rest}${run}` }, [feature]);

      expect(notices).toHaveLength(count);
    },
  );

  it.each([
    ["oxlint", "oxlint src/", 0],
    ["oxlint", "oxlint .", 0],
    ["oxlint", "oxlint ./", 0],
    ["oxlint", "oxlint src", 0],
    ["oxlint", "oxlint ./src", 0],
    ["oxlint", "oxlint ./src/ tests", 0],
    // The shell leaves out names that start with a dot.
    ["oxlint", "oxlint src/**", 1],
    ["oxlint", "oxlint ./src/**", 1],
    ["oxlint", "oxlint src/*", 1],
    ["oxlint", "oxlint src/**/*.ts", 1],
    ["oxlint", "oxlint src/*.ts", 1],
    ["oxlint", "oxlint src/*.js", 1],
    ["oxlint", "oxlint src/*/deep", 1],
    ["oxfmt", "oxfmt --check src", 0],
    ["oxfmt", "oxfmt --check src/*.ts", 1],
    ["oxfmt", "oxfmt --check src '!src/deep/**'", 1],
    ["oxfmt", "oxfmt --check src \\!src/deep/**", 1],
    ["oxfmt", 'oxfmt --check src "\\!src/deep/**"', 1],
    ["oxfmt", "oxfmt --check . ./!src/deep", 1],
    ["eslint", 'eslint "src/**"', 1],
    ["eslint", "eslint src/**/*.js", 1],
    ["eslint", 'eslint "src/**/*.test.ts"', 1],
    // Quoted, ESLint expands it itself and checks no deeper folder.
    ["eslint", 'eslint "src/*"', 1],
  ] as const)(
    "takes only paths that cover the whole source: %s with %j",
    async (feature, run, count) => {
      const { notices } = await mergeScripts({ check: `tsc --noEmit && ${run}` }, [feature]);

      expect(notices).toHaveLength(count);
    },
  );

  it.each(["pnpm", "bun"] as const)(
    "counts every script it generates for %s as running its checks",
    (packageManager) => {
      // The features that change a script or its paths, in every combination.
      const selections = (
        [
          "oxfmt",
          "oxlint",
          "strict-lint",
          "eslint",
          "vitest",
          "mutation-testing",
          "vite-react",
        ] as const
      ).reduce<readonly (readonly OptionalFeatureId[])[]>(
        (subsets, feature) => [...subsets, ...subsets.map((subset) => [...subset, feature])],
        [[]],
      );

      const missing = selections.flatMap((features) =>
        [true, false].flatMap((tests) => {
          const selection = createFeatureSelection(features, packageManager);
          return missingChecks(
            projectScripts(selection, { tests }),
            projectChecks(selection, { tests }),
            (script) => script,
          );
        }),
      );

      expect(missing).toEqual([]);
    },
  );

  it.each([
    ["stryker run --concurrency 2 stryker.config.mjs", 0],
    ["stryker run other.config.json", 1],
    ["stryker run --mutate src/a.ts", 1],
    ["stryker run --incremental", 1],
  ])("tells whether %j uses the merged Stryker config", async (mutation, count) => {
    const { notices } = await mergeScripts({ mutation }, ["mutation-testing"]);

    expect(notices).toHaveLength(count);
  });
});

describe("features removed by hand", () => {
  type Contents = Awaited<ReturnType<typeof readPackage>>;
  /** Creates a project, edits its package.json, and merges the same features into it twice. */
  const mergeInto = async (
    created: readonly OptionalFeatureId[],
    edit: (contents: Contents) => object,
    features: readonly OptionalFeatureId[],
  ): Promise<{ readonly scripts: Record<string, string>; readonly notices: readonly string[] }> => {
    const { directory } = await generate(created);
    const contents = edit(await readPackage(directory));
    await writeFile(join(directory, "package.json"), JSON.stringify(contents, null, 2), "utf8");
    const merge = { targetDirectory: directory, selection: createFeatureSelection(features) };

    const { notices } = await mergeProject(merge);
    const { scripts } = await readPackage(directory);
    const repeated = await mergeProject(merge);

    expect(repeated.files).toEqual([]);
    expect(repeated.notices).toEqual(notices);
    return { scripts, notices };
  };
  const without = (values: Record<string, string>, ...names: readonly string[]) =>
    Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)));
  const removeOxlint =
    (scripts: Record<string, string>) =>
    (contents: Contents): object => ({
      ...contents,
      scripts: { ...without(contents.scripts, "lint"), ...scripts },
      devDependencies: without(contents.devDependencies, "oxlint"),
    });
  const check = "pnpm typecheck && pnpm test";
  const lacksOxfmt =
    'package.json: the kept script "check" does not run Oxfmt. Add "pnpm format:check" to it.';

  it("does not bring back the script, and does not report it", async () => {
    const { scripts, notices } = await mergeInto(["oxlint", "vitest"], removeOxlint({ check }), [
      "oxfmt",
    ]);

    expect(scripts).not.toHaveProperty("lint");
    expect(scripts["check"]).toBe(check);
    expect(scripts["format:check"]).toBe("oxfmt --check .");
    expect(notices).toEqual([lacksOxfmt]);
  });

  it("does not bring back or report one of two linters", async () => {
    const { scripts, notices } = await mergeInto(
      ["oxlint", "eslint", "vitest"],
      removeOxlint({ check: `pnpm lint && ${check}`, lint: "eslint src tests" }),
      ["typed-errors"],
    );

    expect(scripts["lint"]).toBe("eslint src tests");
    expect(notices).toEqual([]);
  });

  it("does not bring back a linter with the script of another one", async () => {
    const { scripts, notices } = await mergeInto(
      ["oxlint"],
      removeOxlint({ check: "pnpm typecheck" }),
      ["eslint"],
    );

    expect(scripts["lint"]).toBe("eslint src");
    expect(notices).toEqual([
      'package.json: the kept script "check" does not run ESLint. Add "pnpm lint" to it.',
    ]);
  });

  it("keeps calling the script that replaced a removed tool", async () => {
    const { scripts, notices } = await mergeInto(
      ["oxlint", "vitest"],
      removeOxlint({ lint: "biome lint ." }),
      ["oxfmt"],
    );

    expect(scripts["lint"]).toBe("biome lint .");
    expect(scripts["check"]).toBe("pnpm format:check && pnpm lint && pnpm typecheck && pnpm test");
    expect(notices).toEqual([]);
  });

  it("keeps linting the tests of a project that left Vitest", async () => {
    const { scripts, notices } = await mergeInto(
      ["eslint", "vitest"],
      (contents) => ({
        ...contents,
        scripts: { ...contents.scripts, test: "jest" },
        devDependencies: without(contents.devDependencies, "vitest"),
      }),
      ["oxlint"],
    );

    expect(scripts["lint"]).toBe("oxlint src tests && eslint src tests");
    expect(scripts["test"]).toBe("jest");
    expect(notices).toEqual([]);
  });

  it("does not call a removed script from a check that it adds", async () => {
    const { scripts, notices } = await mergeInto(
      ["oxlint", "vitest"],
      (contents) => ({ ...contents, scripts: without(contents.scripts, "lint", "check") }),
      ["oxfmt"],
    );

    expect(scripts).not.toHaveProperty("lint");
    expect(scripts["check"]).toBe("pnpm format:check && pnpm typecheck && pnpm test");
    expect(notices).toEqual([]);
  });

  it("leaves out the script while the dependency is still there", async () => {
    const { scripts, notices } = await mergeInto(
      ["oxlint", "vitest"],
      (contents) => ({ ...contents, scripts: { ...without(contents.scripts, "lint"), check } }),
      ["oxfmt"],
    );

    expect(scripts).not.toHaveProperty("lint");
    expect(notices).toEqual([lacksOxfmt]);
  });

  it("adds the script when the command selects the feature again", async () => {
    const { scripts, notices } = await mergeInto(["oxlint", "vitest"], removeOxlint({ check }), [
      "oxlint",
    ]);

    expect(scripts["lint"]).toBe("oxlint .");
    expect(notices).toEqual([
      'package.json: the kept script "check" does not run Oxlint. Add "pnpm lint" to it.',
    ]);
  });

  it.each(
    (["pnpm", "bun"] as const).flatMap((packageManager) =>
      (
        [
          [["vitest", "mutation-testing"], "github-actions"],
          [["vitest", "mutation-testing", "github-actions"], "gitleaks"],
        ] as const
      ).flatMap(([created, added]) =>
        ["deleted", "renamed"].map((change) => ({ packageManager, created, added, change })),
      ),
    ),
  )(
    "adds no $packageManager step for a $change mutation script: $created, then $added",
    async ({ packageManager, created, added, change }) => {
      const { directory } = await generate(created, packageManager);
      const contents = await readPackage(directory);
      const scripts = {
        ...without(contents.scripts, "mutation"),
        ...(change === "renamed" ? { "test:mutation": "stryker run" } : {}),
      };
      await writeFile(join(directory, "package.json"), JSON.stringify({ ...contents, scripts }));
      const workflowPath = join(directory, ".github/workflows/ci.yml");
      if (added === "gitleaks") {
        const workflow = await readFile(workflowPath, "utf8");
        const edited = workflow.replace(/^.*\bmutation\n/m, "");
        expect(edited).not.toBe(workflow);
        await writeFile(workflowPath, edited);
      }

      await mergeProject({
        targetDirectory: directory,
        selection: createFeatureSelection([added], packageManager),
      });

      expect((await readPackage(directory)).scripts).toEqual(scripts);
      const workflow = await readFile(workflowPath, "utf8");
      expect(workflow).toContain(`- run: ${packageManager} check`);
      expect(workflow).not.toContain("mutation");
    },
  );

  it("adds the script that a replaced one calls", async () => {
    const { scripts, notices } = await mergeInto(["oxlint", "vitest"], removeOxlint({}), ["oxfmt"]);

    expect(scripts["check"]).toBe("pnpm format:check && pnpm lint && pnpm typecheck && pnpm test");
    expect(scripts["lint"]).toBe("oxlint .");
    expect(notices).toEqual([]);
  });
});

describe("every ordered pair of features", () => {
  /** What proves that a feature's check runs: a command of `check`, or a line of the workflow. */
  const proofs: Readonly<Record<OptionalFeatureId, { tool: string; command: RegExp } | null>> = {
    oxfmt: { tool: "Oxfmt", command: /^oxfmt --check / },
    oxlint: { tool: "Oxlint", command: /^oxlint / },
    "anti-slop": { tool: "Oxlint", command: /^oxlint / },
    "anti-slop-effect": { tool: "Oxlint", command: /^oxlint / },
    "strict-lint": { tool: "Oxlint", command: /^oxlint / },
    eslint: { tool: "ESLint", command: /^eslint / },
    ultracite: { tool: "Oxlint", command: /^oxlint / },
    "strict-types": { tool: "TypeScript", command: /^tsc --noEmit$/ },
    "typed-errors": { tool: "TypeScript", command: /^tsc --noEmit$/ },
    vitest: { tool: "Vitest", command: /^vitest run/ },
    "property-testing": { tool: "Vitest", command: /^vitest run/ },
    "state-machine-testing": { tool: "Vitest", command: /^vitest run/ },
    "mutation-testing": { tool: "Stryker", command: /^stryker run$/ },
    "agent-context": null,
    "github-actions": { tool: "GitHub Actions", command: /^- run: (?:pnpm|bun) check$/ },
    gitleaks: { tool: "Gitleaks", command: /^- uses: gitleaks\/gitleaks-action/ },
    "dependency-audit": { tool: "audit", command: /^- run: (?:pnpm|bun) audit / },
    "vite-react": { tool: "Vite", command: /^vite build$/ },
    "react-compiler-babel": { tool: "Vite", command: /^vite build$/ },
    "react-compiler-oxc": { tool: "Vite", command: /^vite build$/ },
    "control-plane-template": { tool: "Vite", command: /^vite build$/ },
    "control-plane-overview": { tool: "Vite", command: /^vite build$/ },
    "control-plane-health": { tool: "Vite", command: /^vite build$/ },
    "control-plane-configuration": { tool: "Vite", command: /^vite build$/ },
    "control-plane-operations": { tool: "Vite", command: /^vite build$/ },
    "control-plane-diagnostics": { tool: "Vite", command: /^vite build$/ },
    "control-plane-self-test": { tool: "Vite", command: /^vite build$/ },
    tailwind: null,
    "radix-ui": null,
    "shadcn-ui": null,
    playwright: null,
    "testing-library": null,
    "axe-checks": null,
  };
  const features = featureCatalog.map(({ id }) => id);
  // Like the command line, which gives Ultracite a linter.
  const select = (feature: OptionalFeatureId, packageManager: "pnpm" | "bun") =>
    createFeatureSelection(
      feature === "ultracite" ? ["ultracite", "oxlint"] : [feature],
      packageManager,
    );
  /** The commands that a generated script comes down to. */
  const commands = (scripts: Record<string, string>, name: string): readonly string[] =>
    (scripts[name] ?? "").split(" && ").flatMap((command) => {
      const called = /^(?:pnpm|bun run) (\S+)$/.exec(command)?.[1];
      return called === undefined ? [command] : commands(scripts, called);
    });
  const reached = async (directory: string): Promise<readonly string[]> => {
    const { scripts } = await readPackage(directory);
    const workflow = await read(directory, ".github/workflows/ci.yml").catch(() => "");
    // Mutation testing has a script of its own on purpose.
    return [
      ...commands(scripts, "check"),
      ...commands(scripts, "mutation"),
      ...workflow.split("\n").map((line) => line.trim()),
    ];
  };

  it.each(
    (["pnpm", "bun"] as const).flatMap((packageManager) =>
      features.flatMap((first) =>
        [false, true].map((edited) => ({
          packageManager,
          first,
          scripts: edited ? "edited" : "generated",
        })),
      ),
    ),
  )(
    "runs or names each check merged after $first with $packageManager and $scripts scripts",
    async ({ packageManager, first, scripts }) => {
      const outcomes = await Promise.all(
        features
          .filter((second) => second !== first)
          .map(async (second) => {
            const { directory } = await generateProject({
              targetDirectory: join(await createTemporaryDirectory(), "project"),
              selection: select(first, packageManager),
            });
            const before = await readPackage(directory);
            if (scripts === "edited") {
              const edited = Object.fromEntries(
                Object.entries(before.scripts).map(([name]) => [name, "echo mine"]),
              );
              await writeFile(
                join(directory, "package.json"),
                JSON.stringify({ ...before, scripts: edited }),
                "utf8",
              );
            }
            const proof = proofs[second];
            const merge = (selection: FeatureSelection) =>
              mergeProject({ targetDirectory: directory, selection });
            const wanted = select(second, packageManager);
            // A project cannot change its module system or its Vite config. That is reported, and
            // naming the Vite feature again is the way to add another feature.
            const conflicts = await merge(wanted).then(
              () => [],
              (error: unknown) => {
                if (error instanceof MergeConflictError) return error.conflicts;
                throw error;
              },
            );
            if (conflicts.length > 0) {
              expect(conflicts.join()).toMatch(
                /^(?:tsconfig\.json\.compilerOptions\.module,tsconfig\.json\.compilerOptions\.moduleResolution|vite\.config\.ts)$/,
              );
              expect([proofs[first]?.tool, proof?.tool]).toContain("Vite");
              if (proof?.tool === "Vite") return [];
            }
            // Repeating the merge gives the same lines.
            const { notices } = await merge(
              conflicts.length === 0
                ? wanted
                : createFeatureSelection([first, ...wanted.requested], packageManager),
            );
            const runs =
              proof === null || (await reached(directory)).some((line) => proof.command.test(line));
            const named =
              proof !== null && notices.some((notice) => notice.includes(` ${proof.tool}.`));
            // Exactly one of the two, and generated scripts never need the user.
            return runs !== named && (scripts === "edited" || notices.length === 0)
              ? []
              : [{ second, runs, notices }];
          }),
      );

      expect(outcomes.flat()).toEqual([]);
    },
  );
});

describe("Stryker configs that hide the merged one", () => {
  it.each([
    "stryker.conf.json",
    "stryker.conf.js",
    "stryker.conf.mjs",
    "stryker.conf.cjs",
    "stryker.config.json",
    "stryker.config.js",
  ])("reports %s and writes nothing", async (path) => {
    await expectConflict(
      path,
      "{}\n",
      ["mutation-testing"],
      `${path}: Stryker reads it instead of`,
    );
  });

  it.each(["stryker.config.cjs", ".stryker.conf.json"])(
    "merges beside %s, which Stryker looks for later",
    async (path) => {
      const targetDirectory = await createTemporaryDirectory();
      await writeFile(join(targetDirectory, path), "{}\n", "utf8");

      const { files } = await mergeProject({
        targetDirectory,
        selection: createFeatureSelection(["mutation-testing"]),
      });

      expect(files).toContain("stryker.config.mjs");
    },
  );

  it("does not matter to a merge without mutation testing", async () => {
    const targetDirectory = await createTemporaryDirectory();
    await writeFile(join(targetDirectory, "stryker.conf.json"), "{}\n", "utf8");

    await expect(
      mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) }),
    ).resolves.toBeDefined();
  });
});

describe("old import syntax", () => {
  it("merges a config with an assert clause", async () => {
    const targetDirectory = await createTemporaryDirectory();
    const statement = 'import pkg from "./package.json" assert { type: "json" };';
    await writeFile(
      join(targetDirectory, "vitest.config.ts"),
      `import { defineConfig } from "vitest/config";\n${statement}\nexport default defineConfig({ test: { name: pkg.name } });\n`,
      "utf8",
    );

    await mergeProject({ targetDirectory, selection: createFeatureSelection(["vitest"]) });

    const merged = await read(targetDirectory, "vitest.config.ts");
    expect(merged).toContain(statement);
    expect(merged).toContain('include: ["tests/**/*.test.ts"]');
  });
});

async function expectConflict(
  path: string,
  existing: string,
  features: Parameters<typeof createFeatureSelection>[0],
  conflict: string,
): Promise<void> {
  const targetDirectory = await createTemporaryDirectory();
  await writeFile(join(targetDirectory, path), existing, "utf8");

  await expect(
    mergeProject({ targetDirectory, selection: createFeatureSelection(features) }),
  ).rejects.toThrow(conflict);

  expect(await readdir(targetDirectory)).toEqual([path]);
  expect(await read(targetDirectory, path)).toBe(existing);
}

async function generate(
  features: Parameters<typeof createFeatureSelection>[0],
  packageManager: "pnpm" | "bun" = "pnpm",
): Promise<{ readonly directory: string; readonly files: readonly string[] }> {
  return generateProject({
    targetDirectory: join(await createTemporaryDirectory(), "project"),
    selection: createFeatureSelection(features, packageManager),
  });
}

function read(directory: string, path: string): Promise<string> {
  return readFile(join(directory, path), "utf8");
}

async function readPackage(directory: string): Promise<PackageContents> {
  return JSON.parse(await read(directory, "package.json")) as PackageContents;
}

it.each([
  [highSelection, lowSelection],
  [lowSelection, highSelection],
])("keeps the stronger release policy across a $preset merge %#", async (initial, selection) => {
  const targetDirectory = join(await createTemporaryDirectory(), "policy");
  await generateProject({ targetDirectory, selection: initial });
  await mergeProject({ targetDirectory, selection });
  const read = async (file: string) =>
    JSON.parse(await readFile(join(targetDirectory, ".agent-stack", file), "utf8"));
  expect(await read("manifest.json")).toMatchObject({
    initialPreset: initial.preset,
    presets: ["high"],
    selection: { presets: ["high"] },
  });
  expect(await read("shipping-gates.json")).toEqual({ gates: shippingGates(highSelection) });
});
