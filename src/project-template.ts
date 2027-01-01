import {
  packageManagerVersions,
  shippingGates,
  type FeatureId,
  type FeatureSelection,
  type PackageManager,
} from "./catalog.js";
import { agentInstructionsSection, readmeRatingsSection, type RatingRecord } from "./ratings.js";
import { antiSlopAssets } from "./anti-slop-assets.js";
import { starterAssets } from "./starter-assets.js";
import { createManifest, featureForPath, sha256 } from "./manifest.js";
import {
  controlPlaneDependencies,
  controlPlaneFiles,
  controlPlaneScripts,
  controlPlaneTailwindFiles,
  controlPlaneTestFiles,
} from "./control-plane-template.js";

const eslintSupportDependencies = {
  "@typescript-eslint/eslint-plugin": "^8.69.0",
  "@typescript-eslint/parser": "^8.69.0",
  "eslint-config-prettier": "^10.1.8",
  "eslint-import-resolver-typescript": "^4.4.5",
  "eslint-plugin-compat": "^7.0.2",
  "eslint-plugin-cypress": "^7.0.1",
  "eslint-plugin-github": "6.1.2",
  "eslint-plugin-html": "^8.2.0",
  "eslint-plugin-import-x": "^4.17.1",
  "eslint-plugin-jsdoc": "^64.3.5",
  "eslint-plugin-n": "^18.3.0",
  "eslint-plugin-prettier": "^5.5.6",
  "eslint-plugin-promise": "^7.3.0",
  "eslint-plugin-sonarjs": "^4.2.0",
  "eslint-plugin-storybook": "^10.6.0",
  "eslint-plugin-unicorn": "^77.0.0",
  "eslint-plugin-unused-imports": "^4.4.1",
  globals: "^17.12.0",
  prettier: "^3.9.6",
} as const;

export function projectFiles(
  projectName: string,
  selection: FeatureSelection,
  {
    examples,
    whole = selection,
    scripts = projectScripts(whole),
    rating = selection.rating,
    operation = "create",
  }: {
    /** Example code and its tests, which a new project starts with and a merge leaves out. */
    readonly examples: boolean;
    /** The selection together with what earlier commands added to the project. */
    readonly whole?: FeatureSelection;
    readonly scripts?: Readonly<Record<string, string>>;
    /** The ratings to write, which after a merge include those of earlier runs. */
    readonly rating?: RatingRecord | undefined;
    readonly operation?: "create" | "merge";
  },
): Readonly<Record<string, string>> {
  // During a merge, `selection` describes this invocation while `whole` is the
  // complete resolved project state. Stable project-level artifacts must be
  // rendered from the latter so repeating a merge is byte-identical.
  const projectSelection = whole;
  const manifestSelection: FeatureSelection = whole;
  const files: Record<string, string> = {
    "package.json": packageJson(projectName, projectSelection, { examples, scripts }),
    "tsconfig.json": tsconfig(projectSelection),
    ".gitignore": text`
      node_modules/
      dist/
      coverage/
      reports/
      .stryker-tmp/
      .DS_Store
    `,
    "README.md": projectReadme(projectName, projectSelection, rating, scripts),
    ".agent-stack/commands.json": commandsJson(projectSelection, scripts),
  };

  if (has(selection, "vite-react")) {
    Object.assign(files, viteReactFiles(selection));
  } else {
    files["tsconfig.build.json"] = json({
      extends: "./tsconfig.json",
      compilerOptions: {
        outDir: "dist",
        rootDir: "src",
        declaration: true,
        sourceMap: true,
        types: ["node"],
      },
      include: ["src/**/*.ts"],
    });
    if (examples) files["src/index.ts"] = sourceEntryPoint();
  }
  Object.assign(
    files,
    controlPlaneFiles(projectSelection),
    controlPlaneTailwindFiles(projectSelection),
  );
  if (has(projectSelection, "tailwind")) {
    const main = files["src/main.tsx"];
    if (main !== undefined) {
      files["src/main.tsx"] = main.replace(
        'import { App } from "./app";',
        'import "./index.css";\n\nimport { App } from "./app";',
      );
    }
  }
  Object.assign(files, checkFiles(selection));
  if (examples) Object.assign(files, exampleFiles(selection));
  Object.assign(files, controlPlaneTestFiles(projectSelection));

  if (shippingGates(selection).length > 0) {
    files[".agent-stack/shipping-gates.json"] = shippingGatePolicy(selection);
  }

  if (has(selection, "oxlint")) {
    files["oxlint.config.ts"] = oxlintConfig(selection);
    if (has(selection, "anti-slop") && !has(selection, "ultracite")) {
      Object.assign(files, antiSlopAssets);
    }
  }
  if (has(selection, "eslint")) {
    files["eslint.config.mjs"] = eslintConfig(selection);
  }
  if (has(selection, "vitest")) {
    files["vitest.config.ts"] = vitestConfig(selection);
  }
  if (has(selection, "mutation-testing")) {
    files["stryker.config.mjs"] = strykerConfig(selection);
  }
  if (has(selection, "github-actions")) {
    // A merge leaves the script out when the user has removed it.
    files[".github/workflows/ci.yml"] = githubWorkflow(
      selection,
      Object.hasOwn(scripts, "mutation"),
    );
  }
  if (has(selection, "gitleaks")) {
    files[".gitleaks.toml"] = text`
      title = "${projectName} gitleaks configuration"

      [extend]
      useDefault = true
    `;
  }
  if (has(selection, "agent-context")) {
    Object.assign(files, agentContextFiles(selection, rating));
  }

  const managedFiles = Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path !== ".agent-stack/manifest.json")
      .map(([path, content]) => [
        path,
        { capability: featureForPath(path, projectSelection), sha256: sha256(content) },
      ]),
  );
  files[".agent-stack/manifest.json"] = json(
    createManifest(manifestSelection, managedFiles, rating, operation),
  );

  return files;
}

/** The files a check does nothing without. */
function checkFiles(selection: FeatureSelection): Readonly<Record<string, string>> {
  return selectedStarters([
    [has(selection, "strict-lint"), "oxlint.strict.mjs"],
    [has(selection, "strict-lint"), "oxlint.strict.d.mts"],
    [has(selection, "typed-errors"), "src/result.ts"],
  ]);
}

function exampleFiles(selection: FeatureSelection): Readonly<Record<string, string>> {
  const vitest = has(selection, "vitest");
  if (has(selection, "control-plane-template")) {
    return vitest ? { "tests/index.test.ts": controlPlaneExampleTest() } : {};
  }
  return {
    ...selectedStarters([
      [has(selection, "strict-types"), "src/ids.ts"],
      [has(selection, "strict-types") && vitest, "tests/ids.test.ts"],
      [has(selection, "typed-errors") && vitest, "tests/result.test.ts"],
      [has(selection, "property-testing"), "src/ranking.ts"],
      [has(selection, "property-testing"), "tests/ranking.test.ts"],
      [has(selection, "state-machine-testing"), "src/poll.ts"],
      [has(selection, "state-machine-testing"), "tests/poll.test.ts"],
    ]),
    ...(vitest ? { "tests/index.test.ts": exampleTest(selection) } : {}),
  };
}

export function controlPlaneExampleTest(): string {
  return text`
    import { expect, it } from "vitest";

    import { routeRegistry } from "../src/control-plane/route-registry.js";

    it("registers the selected control-plane routes", () => {
      expect(routeRegistry).toBeDefined();
    });
  `;
}

function selectedStarters(
  starters: readonly (readonly [boolean, keyof typeof starterAssets])[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    starters.flatMap(([selected, path]) => (selected ? [[path, starterAssets[path]]] : [])),
  );
}

/** A command that checks the project, and the script that runs it. */
export interface ProjectCheck {
  readonly tool: "oxfmt" | "oxlint" | "eslint" | "tsc" | "vite" | "vitest" | "stryker";
  readonly script: string;
  readonly command: string;
}

/** The feature that brings each tool, and the package it needs. TypeScript is always there. */
export const toolSources: Readonly<
  Record<
    Exclude<ProjectCheck["tool"], "tsc">,
    { readonly feature: FeatureId; readonly dependency: string }
  >
> = {
  oxfmt: { feature: "oxfmt", dependency: "oxfmt" },
  oxlint: { feature: "oxlint", dependency: "oxlint" },
  eslint: { feature: "eslint", dependency: "eslint" },
  vite: { feature: "vite-react", dependency: "vite" },
  vitest: { feature: "vitest", dependency: "vitest" },
  stryker: { feature: "mutation-testing", dependency: "@stryker-mutator/core" },
};

/** `tests` is false for an existing project without that folder, which ESLint refuses to lint. */
export function projectChecks(
  selection: FeatureSelection,
  { tests = true }: { readonly tests?: boolean } = {},
): readonly ProjectCheck[] {
  const lintTargets = [
    "src",
    ...(has(selection, "vitest") ? ["tests"] : []),
    ...(has(selection, "vite-react") ? ["vite.config.ts"] : []),
  ].join(" ");
  const oxlintTargets = has(selection, "strict-lint")
    ? `${lintTargets} oxlint.config.ts oxlint.strict.mjs oxlint.strict.d.mts`
    : lintTargets;
  const eslintOptions =
    has(selection, "vitest") && !tests ? "--no-error-on-unmatched-pattern " : "";
  const checks: readonly (readonly [boolean, ProjectCheck])[] = [
    [
      has(selection, "oxfmt"),
      { tool: "oxfmt", script: "format:check", command: "oxfmt --check ." },
    ],
    [
      has(selection, "oxlint"),
      {
        tool: "oxlint",
        script: "lint",
        command: has(selection, "eslint") ? `oxlint ${oxlintTargets}` : "oxlint .",
      },
    ],
    [
      has(selection, "eslint"),
      { tool: "eslint", script: "lint", command: `eslint ${eslintOptions}${lintTargets}` },
    ],
    [true, { tool: "tsc", script: "typecheck", command: "tsc --noEmit" }],
    [has(selection, "vite-react"), { tool: "vite", script: "build", command: "vite build" }],
    [has(selection, "vitest"), { tool: "vitest", script: "test", command: "vitest run" }],
    [
      has(selection, "mutation-testing"),
      { tool: "stryker", script: "mutation", command: "stryker run" },
    ],
  ];
  return checks.flatMap(([selected, check]) => (selected ? [check] : []));
}

export function projectScripts(
  selection: FeatureSelection,
  options?: Parameters<typeof projectChecks>[1],
): Readonly<Record<string, string>> {
  const checks = projectChecks(selection, options);
  const names = [...new Set(checks.map(({ script }) => script))];
  return {
    ...(has(selection, "vite-react")
      ? { dev: "vite", build: "vite build", preview: "vite preview" }
      : { dev: "tsx watch src/index.ts", build: "tsc -p tsconfig.build.json" }),
    typecheck: "tsc --noEmit",
    ...(has(selection, "oxfmt") ? { format: "oxfmt ." } : {}),
    ...Object.fromEntries(
      names.map((name) => [
        name,
        checks
          .flatMap(({ script, command }) => (script === name ? [command] : []))
          .map((command) =>
            name === "test" && options?.tests === false && command === "vitest run"
              ? "vitest run --passWithNoTests"
              : command,
          )
          .join(" && "),
      ]),
    ),
    // Mutation testing is too slow for `check`, so it has a CI step of its own.
    check: names
      .filter((name) => name !== "mutation")
      .map((name) => packageScriptCommand(selection.packageManager, name))
      .join(" && "),
    ...controlPlaneScripts(selection),
  };
}

export interface CommandRecord {
  readonly name: string;
  readonly command: string;
  readonly longRunning?: boolean;
  readonly args?: readonly string[];
}

export interface CommandInventory {
  readonly packageScripts: Readonly<Record<string, CommandRecord>>;
  readonly generatedCli: readonly CommandRecord[];
  readonly documented: readonly CommandRecord[];
}

export function commandInventory(
  selection: FeatureSelection,
  scripts = projectScripts(selection),
): CommandInventory {
  const packageScripts = Object.fromEntries(
    Object.entries(scripts).map(([name, command]) => [
      name,
      { name, command, ...(name === "dev" || name === "preview" ? { longRunning: true } : {}) },
    ]),
  );
  const documentedNames = ["dev", "build", "preview", "test", "mutation", "check"].filter((name) =>
    Object.hasOwn(packageScripts, name),
  );
  const generatedCli = Object.hasOwn(packageScripts, "control-plane:smoke")
    ? [packageScripts["control-plane:smoke"]!]
    : [];
  return {
    packageScripts,
    generatedCli: generatedCli.map((command) => ({
      name: "control-plane:smoke",
      command: command.command,
      args: [],
    })),
    documented: [
      ...documentedNames.map((name) => packageScripts[name]!),
      ...["control-plane:smoke", "test:component", "test:a11y", "test:e2e"]
        .filter((name) => Object.hasOwn(packageScripts, name))
        .map((name) => packageScripts[name]!),
    ],
  };
}

function commandsJson(
  selection: FeatureSelection,
  scripts: Readonly<Record<string, string>>,
): string {
  return json(commandInventory(selection, scripts));
}

function packageJson(
  projectName: string,
  selection: FeatureSelection,
  {
    examples,
    scripts,
  }: { readonly examples: boolean; readonly scripts: Readonly<Record<string, string>> },
): string {
  const viteReact = has(selection, "vite-react");
  const dependencies: Record<string, string> = viteReact
    ? { react: "^19.0.0", "react-dom": "^19.0.0" }
    : {};
  const devDependencies: Record<string, string> = {
    "@types/node": "^22.15.30",
    typescript: "^5.8.3",
  };
  if (!viteReact) devDependencies.tsx = "^4.20.3";

  if (viteReact) {
    Object.assign(devDependencies, {
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "@vitejs/plugin-react": "^6.1.0",
      vite: "^8.0.0",
    });
    if (has(selection, "react-compiler-babel")) {
      Object.assign(devDependencies, {
        "@babel/core": "^7.29.0",
        "@rolldown/plugin-babel": "^0.2.4",
        "babel-plugin-react-compiler": "^1.0.0",
      });
    }
    if (has(selection, "react-compiler-oxc")) {
      devDependencies["oxc-transform-react"] = "^0.145.0";
    }
  }
  if (has(selection, "oxfmt")) devDependencies.oxfmt = "^0.16.0";
  if (has(selection, "oxlint")) devDependencies.oxlint = "^1.81.0";
  if (has(selection, "strict-lint")) devDependencies["oxlint-tsgolint"] = "^7.1.2000";
  if (has(selection, "eslint")) {
    devDependencies.eslint = "^10.9.1";
    devDependencies["@typescript-eslint/parser"] = "^8.69.0";
    if (has(selection, "ultracite")) {
      Object.assign(devDependencies, eslintSupportDependencies);
    }
  }
  if (has(selection, "anti-slop") && !has(selection, "ultracite")) {
    devDependencies["@oxlint/plugins"] = "1.81.0";
  }
  if (has(selection, "ultracite")) {
    devDependencies.ultracite = "^7.10.8";
  }

  if (has(selection, "vitest")) devDependencies.vitest = viteReact ? "^4.1.0" : "^3.2.2";
  if (has(selection, "property-testing")) {
    devDependencies["@fast-check/vitest"] = "^0.3.0";
    devDependencies["fast-check"] = "^4.9.0";
  }
  if (has(selection, "state-machine-testing")) devDependencies["fast-check"] = "^4.9.0";
  if (has(selection, "mutation-testing")) {
    // Only the example App test renders into a DOM.
    if (viteReact && examples) devDependencies.jsdom = "^27.0.0";
    devDependencies["@stryker-mutator/core"] = "^10.0.0";
    devDependencies["@stryker-mutator/vitest-runner"] = "^10.0.0";
  }
  Object.assign(devDependencies, controlPlaneDependencies(selection));

  const packageContents: Record<string, unknown> = {
    name: projectName,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts,
    engines: { node: viteReact ? ">=22.12" : ">=22" },
    packageManager: `${selection.packageManager}@${packageManagerVersions[selection.packageManager]}`,
    devDependencies,
  };
  if (viteReact) packageContents.dependencies = dependencies;
  return json(packageContents);
}

const strictCompilerOptions = {
  allowUnreachableCode: false,
  allowUnusedLabels: false,
  noFallthroughCasesInSwitch: true,
  noImplicitOverride: true,
  noImplicitReturns: true,
  noPropertyAccessFromIndexSignature: true,
  noUncheckedSideEffectImports: true,
} as const;

function tsconfig(selection: FeatureSelection): string {
  const viteReact = has(selection, "vite-react");
  const include = viteReact ? ["src/**/*.ts", "src/**/*.tsx", "vite.config.ts"] : ["src/**/*.ts"];
  const types = viteReact ? ["node", "vite/client"] : ["node"];
  if (has(selection, "vitest")) {
    include.push("tests/**/*.ts");
    if (has(selection, "testing-library") || has(selection, "axe-checks")) {
      include.push("tests/**/*.tsx");
    }
    types.push("vitest/globals");
  }

  return json({
    compilerOptions: {
      target: "ES2023",
      module: viteReact ? "ESNext" : "NodeNext",
      moduleResolution: viteReact ? "Bundler" : "NodeNext",
      jsx: viteReact ? "react-jsx" : undefined,
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      ...(has(selection, "strict-types") ? strictCompilerOptions : {}),
      verbatimModuleSyntax: true,
      types,
      skipLibCheck: true,
    },
    include,
  });
}

function sourceEntryPoint(): string {
  return text`
    export const greet = (name: string): string => {
      const normalizedName = name.trim();
      if (normalizedName.length === 0) {
        throw new Error("A non-empty name is required to create a greeting.");
      }
      return \`Hello, \${normalizedName}!\`;
    };

    if (
      process.argv[1]?.endsWith("index.ts") === true ||
      process.argv[1]?.endsWith("index.js") === true
    ) {
      process.stdout.write(\`\${greet("agent")}\\n\`);
    }
  `;
}

function viteReactFiles(selection: FeatureSelection): Readonly<Record<string, string>> {
  return {
    "index.html": text`
      <!doctype html>
      <html lang="en">
        <head>
          <meta charset="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>React app</title>
        </head>
        <body>
          <div id="root"></div>
          <script type="module" src="/src/main.tsx"></script>
        </body>
      </html>
    `,
    "src/app.tsx": text`
      import { useState } from "react";

      export const App = () => {
        const [count, setCount] = useState(0);

        return (
          <main>
            <h1>Vite + React</h1>
            <button
              onClick={() => {
                setCount((current) => current + 1);
              }}
            >
              Count is {count}
            </button>
          </main>
        );
      };
    `,
    "src/main.tsx": text`
      import { StrictMode } from "react";
      import { createRoot } from "react-dom/client";

      import { App } from "./app";

      const container = document.querySelector("#root");
      if (container === null) {
        throw new Error("The app root element is missing.");
      }

      createRoot(container).render(
        <StrictMode>
          <App />
        </StrictMode>,
      );
    `,
    "vite.config.ts": viteConfig(selection),
  };
}

function viteConfig(selection: FeatureSelection): string {
  const reactPlugin = has(selection, "react-compiler-babel")
    ? "react(), babel({ presets: [reactCompilerPreset()] })"
    : has(selection, "react-compiler-oxc")
      ? "react({ compiler: true })"
      : "react()";
  const imports = [
    'import { defineConfig } from "vite";',
    has(selection, "control-plane-configuration") ? 'import type { Plugin } from "vite";' : "",
    'import react from "@vitejs/plugin-react";',
    has(selection, "react-compiler-babel")
      ? 'import { reactCompilerPreset } from "@vitejs/plugin-react";'
      : "",
    has(selection, "react-compiler-babel") ? 'import babel from "@rolldown/plugin-babel";' : "",
    has(selection, "tailwind") ? 'import tailwindcss from "@tailwindcss/vite";' : "",
  ]
    .filter(Boolean)
    .join("\n");
  const plugins = [reactPlugin, has(selection, "tailwind") ? "tailwindcss()" : ""]
    .filter(Boolean)
    .join(", ");
  const middleware = has(selection, "control-plane-configuration")
    ? [
        "const controlPlaneConfigPlugin: Plugin = {",
        "  configureServer(server) {",
        '    server.middlewares.use("/__control-plane/config", (request, response, next) => {',
        "      void (async () => {",
        '        if (request.method === "GET") {',
        "          try {",
        '            const { readConfiguration } = await import("./src/control-plane/adapters/reference.js");',
        '            response.setHeader("content-type", "application/json");',
        "            response.end(JSON.stringify(await readConfiguration()));",
        "          } catch {",
        "            response.statusCode = 500;",
        '            response.end(JSON.stringify({ error: "Configuration is unavailable." }));',
        "          }",
        "          return;",
        "        }",
        '        if (request.method !== "POST") {',
        "          next();",
        "          return;",
        "        }",
        '        let body = "";',
        '        request.on("data", (chunk) => {',
        "          body += String(chunk);",
        "        });",
        '        request.on("end", () => {',
        "          void (async () => {",
        "            try {",
        "              const { parseJson, validateConfiguration, writeConfiguration } =",
        '                await import("./src/control-plane/adapters/reference.js");',
        "              const value = parseJson(body);",
        "              const validation = validateConfiguration(value);",
        "              if (!validation.valid) {",
        "                response.statusCode = 400;",
        "                response.end(JSON.stringify(validation));",
        "                return;",
        "              }",
        "              await writeConfiguration(value);",
        '              response.setHeader("content-type", "application/json");',
        "              response.end(JSON.stringify(validation));",
        "            } catch {",
        "              response.statusCode = 400;",
        "              response.end(",
        '                JSON.stringify({ errors: { configuration: "Invalid JSON." }, valid: false }),',
        "              );",
        "            }",
        "          })();",
        "        });",
        "      })();",
        "    });",
        "  },",
        '  name: "control-plane-config",',
        "};",
      ].join("\n")
    : "";
  const plugin = middleware.length > 0 ? ", controlPlaneConfigPlugin" : "";
  return `${imports}\n\n${middleware}${middleware.length > 0 ? "\n" : ""}export default defineConfig({\n  plugins: [${plugins}${plugin}],\n});\n`;
}

function eslintConfig(selection: FeatureSelection): string {
  if (!has(selection, "ultracite")) {
    return text`
      import tsParser from "@typescript-eslint/parser";

      export default [
        {
          files: ["**/*.{ts,tsx}"],
          languageOptions: { parser: tsParser },
        },
      ];
    `;
  }

  // Ultracite's test-file rule flags source files that have no tests, so it applies to tests only.
  return text`
    import core from "ultracite/eslint/core";

    export default [
      ...core,
      {
        files: ["src/**/*.{ts,tsx}"],
        rules: { "sonarjs/no-empty-test-file": "off" },
      },
    ];
  `;
}

function oxlintConfig(selection: FeatureSelection): string {
  const ultracite = has(selection, "ultracite");
  const strict = has(selection, "strict-lint");
  const antiSlopPreset = ultracite && has(selection, "anti-slop");
  const imports = [
    'import { defineConfig } from "oxlint";',
    ultracite ? 'import core from "ultracite/oxlint/core";' : "",
    antiSlopPreset ? 'import antislop from "ultracite/oxlint/anti-slop";' : "",
    strict ? 'import strict from "./oxlint.strict.mjs";' : "",
  ].filter(Boolean);
  const extended = [
    ultracite ? "core" : "",
    antiSlopPreset ? "antislop" : "",
    strict ? "strict" : "",
  ].filter(Boolean);

  const plugins = [
    has(selection, "anti-slop")
      ? [
          "    {",
          '      name: "anti-slop",',
          '      specifier: "./tools/oxlint/anti-slop/index.ts",',
          "    },",
        ]
      : [],
    has(selection, "anti-slop-effect")
      ? [
          "    {",
          '      name: "anti-slop-effect",',
          '      specifier: "./tools/oxlint/anti-slop/effect/index.ts",',
          "    },",
        ]
      : [],
  ].flat();

  // Sorted by key, which Ultracite requires when it is added later.
  const body = [
    extended.length > 0 ? [`  extends: [${extended.join(", ")}],`] : [],
    ultracite ? ["  ignorePatterns: core.ignorePatterns,"] : [],
    !ultracite && plugins.length > 0 ? ["  jsPlugins: [", ...plugins, "  ],"] : [],
    strict ? ["  options: { typeAware: true },"] : [],
  ].flat();
  if (body.length === 0) return `${imports.join("\n")}\n\nexport default defineConfig({});\n`;

  return [...imports, "", "export default defineConfig({", ...body, "});", ""].join("\n");
}

function vitestConfig(selection: FeatureSelection): string {
  const testInclude =
    has(selection, "testing-library") || has(selection, "axe-checks")
      ? '"tests/**/*.test.{ts,tsx}"'
      : '"tests/**/*.test.ts"';
  if (has(selection, "vite-react")) {
    return text`
      import { defineConfig, mergeConfig } from "vitest/config";
      import viteConfig from "./vite.config.ts";

      export default mergeConfig(
        viteConfig,
        defineConfig({
          test: {
            include: [${testInclude}],
          },
        }),
      );
    `;
  }

  return text`
    import { defineConfig } from "vitest/config";

    export default defineConfig({
      test: {
        include: [${testInclude}],
      },
    });
  `;
}

function strykerConfig(selection: FeatureSelection): string {
  const mutate = has(selection, "vite-react")
    ? '["src/**/*.ts", "src/**/*.tsx", "!src/main.tsx"]'
    : '["src/**/*.ts"]';
  return text`
    export default {
      mutate: ${mutate},
      plugins: ["@stryker-mutator/vitest-runner"],
      reporters: ["clear-text", "html"],
      testRunner: "vitest",
      thresholds: { break: 60, high: 80, low: 60 },
    };
  `;
}

function exampleTest(selection: FeatureSelection): string {
  if (has(selection, "vite-react") && has(selection, "mutation-testing")) {
    return text`
      // @vitest-environment jsdom
      import { act, createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { renderToStaticMarkup } from "react-dom/server";
      import { describe, expect, it, vi } from "vitest";

      import { App } from "../src/app";

      describe("App", () => {
        it("renders the starter heading and count button", () => {
          const markup = renderToStaticMarkup(createElement(App));
          expect(markup).toContain("<h1>Vite + React</h1>");
          expect(markup).toContain("Count is 0");
        });

        it("counts a click", () => {
          vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
          const container = document.createElement("div");
          const root = createRoot(container);

          act(() => {
            root.render(createElement(App));
          });
          act(() => {
            container.querySelector("button")?.click();
          });

          expect(container.textContent).toContain("Count is 1");

          act(() => {
            root.unmount();
          });
          vi.unstubAllGlobals();
        });
      });
    `;
  }

  if (has(selection, "vite-react")) {
    return text`
      import { createElement } from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { describe, expect, it } from "vitest";

      import { App } from "../src/app";

      describe("App", () => {
        it("renders the starter heading and count button", () => {
          const markup = renderToStaticMarkup(createElement(App));
          expect(markup).toContain("<h1>Vite + React</h1>");
          expect(markup).toContain("Count is 0");
        });
      });
    `;
  }

  if (has(selection, "mutation-testing"))
    return `${greetingTest("describe, expect, it, vi")}${entryPointTest()}`;

  return greetingTest();
}

function entryPointTest(): string {
  return `
const runAs = async (script: string) => {
  const originalArguments = process.argv;
  const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  process.argv = ["node", script];
  vi.resetModules();

  try {
    await import("../src/index.js");
    return [...write.mock.calls];
  } finally {
    process.argv = originalArguments;
    write.mockRestore();
  }
};

describe("running src/index.ts", () => {
  it("prints a greeting when it is the entry point", async () => {
    await expect(runAs("/app/src/index.ts")).resolves.toEqual([["Hello, agent!\\n"]]);
    await expect(runAs("/app/dist/index.js")).resolves.toEqual([["Hello, agent!\\n"]]);
  });

  it("prints nothing when another script imports it", async () => {
    await expect(runAs("/app/other.mjs")).resolves.toEqual([]);
  });
});
`;
}

function greetingTest(names = "describe, expect, it"): string {
  return text`
    import { ${names} } from "vitest";

    import { greet } from "../src/index.js";

    describe("greet", () => {
      it("creates a greeting for a named recipient", () => {
        expect(
          greet("developer"),
          "Expected greet(name) to preserve the supplied recipient in the greeting.",
        ).toBe("Hello, developer!");
      });

      it("explains why an empty recipient is invalid", () => {
        expect(() => greet("   ")).toThrow("A non-empty name is required to create a greeting.");
      });
    });
  `;
}

function githubWorkflow(selection: FeatureSelection, mutation: boolean): string {
  const packageManagerSetup =
    selection.packageManager === "pnpm"
      ? [
          "      - uses: pnpm/action-setup@v4",
          "        with:",
          "          version: 10.11.0",
          "      - uses: actions/setup-node@v4",
          "        with:",
          "          node-version: 22",
          "          cache: pnpm",
        ]
      : ["      - uses: oven-sh/setup-bun@v2", "        with:", "          bun-version: 1.3.14"];
  const lines = [
    "name: CI",
    "",
    "on:",
    "  pull_request:",
    "  push:",
    "    branches: [main]",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  verify:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          fetch-depth: 0",
    ...packageManagerSetup,
    `      - run: ${selection.packageManager} install --frozen-lockfile`,
    `      - run: ${selection.packageManager} check`,
  ];
  if (mutation) {
    lines.push(`      - run: ${packageScriptCommand(selection.packageManager, "mutation")}`);
  }
  (
    [
      ["control-plane:smoke", "control-plane-template"],
      ["test:component", "testing-library"],
      ["test:a11y", "axe-checks"],
    ] as const
  )
    .filter(([, feature]) => has(selection, feature))
    .map(([name]) => name)
    .forEach((name) =>
      lines.push(`      - run: ${packageScriptCommand(selection.packageManager, name)}`),
    );
  if (has(selection, "dependency-audit")) {
    lines.push(`      - run: ${selection.packageManager} audit --audit-level high`);
  }
  if (has(selection, "gitleaks")) {
    lines.push(
      "      - uses: gitleaks/gitleaks-action@v2",
      "        env:",
      "          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
    );
  }
  if (has(selection, "playwright")) {
    lines.push(
      "  browser:",
      "    needs: verify",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      ...packageManagerSetup,
      `      - run: ${selection.packageManager} install --frozen-lockfile`,
      `      - run: ${selection.packageManager} exec playwright install --with-deps chromium`,
      `      - run: ${packageScriptCommand(selection.packageManager, "build")}`,
      `      - run: ${packageScriptCommand(selection.packageManager, "test:e2e")}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function shippingGatePolicy(selection: FeatureSelection): string {
  return json({ gates: shippingGates(selection) });
}

const checkDescriptions: readonly (readonly [FeatureId, string])[] = [
  [
    "strict-lint",
    "Strict linting catches unhandled promises, unsafe `any` values and unhandled `switch` cases. Its rules are in `oxlint.strict.mjs`.",
  ],
  [
    "strict-types",
    "Strict types catch missing returns, fallthrough cases and swapped kinds of ID. New projects start with `src/ids.ts`.",
  ],
  [
    "typed-errors",
    "Typed errors catch a declared failure that a `matchError` call leaves out. The starter is `src/result.ts`.",
  ],
  [
    "property-testing",
    "Property-based testing catches a rule that breaks for an input no example covers. New projects start with `src/ranking.ts` and `tests/ranking.test.ts`.",
  ],
  [
    "state-machine-testing",
    "State-machine testing catches a transition the model forbids. New projects start with `src/poll.ts` and `tests/poll.test.ts`.",
  ],
  [
    "mutation-testing",
    "Mutation testing catches tests that run code without checking it, and fails below a score of 60. Its settings are in `stryker.config.mjs`.",
  ],
];

function projectReadme(
  projectName: string,
  selection: FeatureSelection,
  rating: RatingRecord | undefined,
  scripts: Readonly<Record<string, string>> = projectScripts(selection),
): string {
  const viteReact = has(selection, "vite-react");
  const runScript = (script: string): string =>
    packageScriptCommand(selection.packageManager, script);
  const chosen =
    selection.presets ??
    (selection.mode === "preset" && selection.preset ? [selection.preset] : []);
  const origin =
    chosen.length > 0
      ? `the ${chosen.map((name) => `${name[0]?.toUpperCase()}${name.slice(1)}`).join(", ")} preset`
      : "individually selected features";
  const inventory = commandInventory(selection, scripts);
  const descriptions: Readonly<Record<string, string>> = {
    dev: viteReact ? "start the Vite development server" : "run the entry point in watch mode",
    build: viteReact ? "create the production browser bundle" : "compile production output",
    preview: "preview the production bundle",
    test: "run unit tests",
    mutation: "run Stryker mutation tests",
    check: "run every configured project check",
    "control-plane:smoke": "exercise the deterministic control-plane adapters",
    "test:component": "run component tests",
    "test:a11y": "run accessibility tests",
    "test:e2e": "run Playwright browser tests",
  };
  const commands = Object.keys(inventory.packageScripts)
    .filter((name) => Object.hasOwn(descriptions, name))
    .map((name) => `- \`${runScript(name)}\` — ${descriptions[name]}.`)
    .join("\n");
  const caught = checkDescriptions
    .flatMap(([feature, description]) => (has(selection, feature) ? [`- ${description}`] : []))
    .join("\n");
  const checksSection = caught.length > 0 ? `\n\n    ## What the checks catch\n\n${caught}` : "";

  const readme = text`
    # ${projectName}

    This project was generated by create-agent-stack with ${origin}.

    ## Requirements

    - Node.js ${viteReact ? "22.12 or newer" : "22 or newer"}
    - ${selection.packageManager} ${packageManagerVersions[selection.packageManager]}

    ## Selected features

    ${selection.features.map((feature) => `- \`${feature}\``).join("\n")}

    ## Commands

    ${commands}${checksSection}

    ## Shipping policy

    ${selection.mode === "preset" && selection.preset !== undefined ? `This project uses the ${selection.preset} shipping preset. Review \`.agent-stack/shipping-gates.json\` before declaring a change shippable.` : "Select a shipping preset when the project needs a defined release gate."}
    ${selection.mode === "preset" && selection.preset === "medium" ? "Medium is the default recommendation for production projects." : ""}

    Add capabilities progressively and record each addition in \`.agent-stack/manifest.json\`.
  `;
  return `${readme}${readmeRatingsSection(rating)}`;
}

function agentContextFiles(
  selection: FeatureSelection,
  rating: RatingRecord | undefined,
): Readonly<Record<string, string>> {
  const instructions = agentInstructionsSection(rating);
  const files = {
    "AGENTS.md": text`
      # Agent instructions

      1. Read \`README.md\`, \`docs/GLOSSARY.md\`, and \`.agent-stack/progress.json\` before changing code.
      2. Work on one feature at a time and leave the repository in a passing state.
      3. Run \`${selection.packageManager} check\` before declaring work complete.
      4. Update documentation and progress records when behavior, boundaries, or invariants change.
      5. Never weaken or remove a failing check merely to make it pass.
    `,
    "docs/GLOSSARY.md": text`
      # Glossary

      - **Agent stack:** The selected tools and project artifacts that constrain and guide coding agents.
      - **Feature:** One independently verifiable capability installed by the scaffolder.
      - **Project check:** The aggregate \`${selection.packageManager} check\` command that must pass before work is complete.
      - **Progress manifest:** The structured record used to continue work across agent sessions.
    `,
    ".agent-stack/progress.json": json({
      schemaVersion: 1,
      currentMilestone: "project-generated",
      completed: ["project-generated"],
      next: "Define the first product feature before adding implementation code.",
    }),
  };
  return { ...files, "AGENTS.md": `${files["AGENTS.md"]}${instructions}` };
}

function has(selection: FeatureSelection, feature: FeatureId): boolean {
  return selection.features.includes(feature);
}

export function packageScriptCommand(packageManager: PackageManager, script: string): string {
  return packageManager === "bun" ? `bun run ${script}` : `pnpm ${script}`;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function text(strings: TemplateStringsArray, ...values: readonly unknown[]): string {
  const raw = String.raw({ raw: strings }, ...values);
  const lines = raw.replace(/^\n/, "").split("\n");
  const indentation = Math.min(
    ...lines
      .filter((line) => line.trim().length > 0)
      .map((line) => line.match(/^\s*/)?.[0].length ?? 0),
  );
  return `${lines
    .map((line) => line.slice(indentation))
    .join("\n")
    .trimEnd()}\n`;
}
