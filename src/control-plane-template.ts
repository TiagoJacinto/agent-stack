import type { FeatureId, FeatureSelection } from "./catalog.js";
import { packageScriptCommand } from "./project-template.js";

const routeIds = [
  "control-plane-overview",
  "control-plane-health",
  "control-plane-configuration",
  "control-plane-operations",
  "control-plane-diagnostics",
  "control-plane-self-test",
] as const;

type RouteId = (typeof routeIds)[number];

const has = (selection: FeatureSelection, feature: FeatureId): boolean =>
  selection.features.includes(feature);

const text = (value: TemplateStringsArray, ...values: readonly unknown[]): string => {
  const raw = String.raw({ raw: value }, ...values);
  const lines = raw.replace(/^\n/, "").split("\n");
  const indentation = Math.min(
    ...lines.filter((line) => line.trim()).map((line) => line.match(/^\s*/)?.[0].length ?? 0),
  );
  return `${lines
    .map((line) => line.slice(indentation))
    .join("\n")
    .trimEnd()}\n`;
};

export function controlPlaneFiles(selection: FeatureSelection): Readonly<Record<string, string>> {
  if (!has(selection, "control-plane-template")) return {};
  const files: Record<string, string> = {
    "src/app.tsx": text`
      import { ControlPlaneApp } from "./control-plane/control-plane-app";

      export const App = () => <ControlPlaneApp />;
    `,
    "src/control-plane/contracts.ts": contractsFile(),
    "src/control-plane/adapters/reference.ts": referenceFile(),
    "src/control-plane/route-registry.ts": routeRegistryFile(selection),
    "src/control-plane/control-plane-app.tsx": controlPlaneAppFile(),
    "src/control-plane/commands.ts": commandsFile(),
    "tools/control-plane-smoke.ts": smokeFile(),
  };

  const routeFiles: Readonly<Record<RouteId, string>> = {
    "control-plane-overview": overviewFile(),
    "control-plane-health": healthFile(),
    "control-plane-configuration": configurationFile(),
    "control-plane-operations": operationsFile(),
    "control-plane-diagnostics": diagnosticsFile(),
    "control-plane-self-test": selfTestFile(),
  };
  routeIds.forEach((id) => {
    if (has(selection, id))
      files[`src/control-plane/routes/${id.replace("control-plane-", "")}.tsx`] = routeFiles[id];
  });
  if (has(selection, "control-plane-configuration")) {
    files[".agent-stack/control-plane.config.json"] =
      `${JSON.stringify({ logLevel: "info", pollIntervalMs: 5000 }, null, 2)}\n`;
  }
  return files;
}

export function controlPlaneDependencies(
  selection: FeatureSelection,
): Readonly<Record<string, string>> {
  const dependencies: Record<string, string> = {};
  if (has(selection, "tailwind")) {
    dependencies.tailwindcss = "^4.1.7";
    dependencies["@tailwindcss/vite"] = "^4.1.7";
  }
  if (has(selection, "radix-ui")) dependencies["@radix-ui/react-slot"] = "^1.2.3";
  if (has(selection, "shadcn-ui")) {
    dependencies["class-variance-authority"] = "^0.7.1";
    dependencies.clsx = "^2.1.1";
    dependencies["tailwind-merge"] = "^3.3.0";
  }
  if (has(selection, "testing-library") && has(selection, "vite-react")) {
    dependencies.vitest = "^4.1.0";
    dependencies["@testing-library/jest-dom"] = "^6.6.3";
    dependencies["@testing-library/react"] = "^16.3.0";
    dependencies["@testing-library/user-event"] = "^14.6.1";
    dependencies.jsdom = "^26.1.0";
    dependencies["@types/react"] = "^19.0.0";
    dependencies["@types/react-dom"] = "^19.0.0";
  }
  if (has(selection, "axe-checks") && has(selection, "vite-react")) {
    dependencies["axe-core"] = "^4.10.2";
    dependencies["vitest-axe"] = "^0.1.0";
    dependencies.jsdom = "^26.1.0";
  }
  if (has(selection, "playwright")) dependencies["@playwright/test"] = "^1.52.0";
  if (has(selection, "control-plane-template")) dependencies.tsx = "^4.20.3";
  return dependencies;
}

export function controlPlaneScripts(selection: FeatureSelection): Readonly<Record<string, string>> {
  return {
    ...(has(selection, "control-plane-template")
      ? { "control-plane:smoke": "tsx tools/control-plane-smoke.ts" }
      : {}),
    ...(has(selection, "testing-library") && has(selection, "control-plane-template")
      ? { "test:component": "vitest run tests/component.test.tsx" }
      : {}),
    ...(has(selection, "axe-checks") && has(selection, "control-plane-template")
      ? { "test:a11y": "vitest run tests/a11y.test.tsx" }
      : {}),
    ...(has(selection, "playwright") ? { "test:e2e": "playwright test --pass-with-no-tests" } : {}),
  };
}

export function controlPlaneTestFiles(
  selection: FeatureSelection,
): Readonly<Record<string, string>> {
  const files: Record<string, string> = {};
  if (has(selection, "testing-library") && has(selection, "vite-react")) {
    files["tests/component.test.tsx"] = text`
      // @vitest-environment jsdom
      import { render, screen } from "@testing-library/react";
      import { describe, expect, it } from "vitest";

      import { App } from "../src/app";

      describe("generated component", () => {
        it("renders the starter landmark", () => {
          render(<App />);
          expect(screen.getByRole(${has(selection, "control-plane-template") ? '"banner"' : '"main"'})).toBeTruthy();
        });
      });
    `;
  }
  if (has(selection, "axe-checks") && has(selection, "vite-react")) {
    files["tests/a11y.test.tsx"] = text`
      // @vitest-environment jsdom
      import { render } from "@testing-library/react";
      import { expect, it } from "vitest";
      import { axe } from "vitest-axe";

      import { App } from "../src/app";

      it("has no obvious accessibility violations", async () => {
        const { container } = render(<App />);
        const results = await axe(container);
        expect(results.violations).toHaveLength(0);
      });
    `;
  }
  if (has(selection, "playwright") && has(selection, "vite-react")) {
    files["playwright.config.ts"] = text`
      import { defineConfig } from "@playwright/test";

      export default defineConfig({
        testDir: "./tests/e2e",
        use: { baseURL: "http://127.0.0.1:4173" },
        webServer: {
          command: "${packageScriptCommand(selection.packageManager, "build")} && ${packageScriptCommand(selection.packageManager, "preview")} --host 127.0.0.1 --port 4173",
          port: 4173,
          reuseExistingServer: true,
        },
      });
    `;
    if (has(selection, "control-plane-template"))
      files["tests/e2e/smoke.spec.ts"] = text`
      import { expect, test } from "@playwright/test";

      test("opens the generated control plane", async ({ page }) => {
        await page.goto("/");
        await expect(page.getByRole("banner")).toBeVisible();
      });
    `;
  }
  return files;
}

export function controlPlaneTailwindFiles(
  selection: FeatureSelection,
): Readonly<Record<string, string>> {
  if (!has(selection, "tailwind")) return {};
  return {
    "src/index.css": text`
      @import "tailwindcss";
      :root { color-scheme: light; font-family: system-ui, sans-serif; }
      body { margin: 0; min-width: 20rem; }
    `,
    ...(has(selection, "shadcn-ui")
      ? {
          "src/lib/utils.ts": text`
            import { clsx } from "clsx";
            import type { ClassValue } from "clsx";
            import { twMerge } from "tailwind-merge";

            export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));
          `,
        }
      : {}),
  };
}

function contractsFile(): string {
  return text`
import type React from "react";

export const observedAt = "1970-01-01T00:00:00.000Z" as const;
export type Status = "healthy" | "degraded" | "unavailable" | "unknown" | "pending";
export type RouteId =
  | "overview"
  | "health"
  | "configuration"
  | "operations"
  | "diagnostics"
  | "self-test";
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  readonly [key: string]: JsonValue;
}
export interface StatusResult {
  readonly data?: JsonValue;
  readonly message: string;
  readonly observedAt: string;
  readonly status: Status;
}
export interface RouteDefinition {
  readonly id: RouteId;
  readonly label: string;
  readonly render: () => React.ReactElement;
  readonly result: () => StatusResult;
}
export interface ControlPlaneConfig {
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly pollIntervalMs: number;
  readonly [key: string]: JsonValue;
}
export interface ConfigurationValidation {
  readonly errors: Readonly<Record<string, string>>;
  readonly valid: boolean;
  readonly value?: ControlPlaneConfig;
}
export type OperationAction = "refresh" | "rebuild";
export interface OperationRequest {
  readonly action: OperationAction;
  readonly confirmed: boolean;
  readonly simulateFailure?: boolean;
}
export interface OperationResult extends StatusResult {
  readonly action: OperationAction;
}
export interface DiagnosticRecord {
  readonly name: string;
  readonly redacted: boolean;
  readonly status: Status;
  readonly value: JsonValue;
}
export interface SelfTestResult extends StatusResult {
  readonly checks: readonly {
    readonly message: string;
    readonly name: string;
    readonly passed: boolean;
  }[];
}
  `;
}

function referenceFile(): string {
  return text`
import type {
  ConfigurationValidation,
  ControlPlaneConfig,
  DiagnosticRecord,
  JsonObject,
  JsonValue,
  OperationRequest,
  OperationResult,
  SelfTestResult,
  Status,
  StatusResult,
} from "../contracts.js";

import { observedAt } from "../contracts.js";

export const defaultConfig: ControlPlaneConfig = { logLevel: "info", pollIntervalMs: 5000 };

const isJsonObject = (value: JsonValue): value is JsonObject =>
  value !== null && !Array.isArray(value) && value === Object(value);

const readField = (object: JsonObject, key: string): JsonValue | undefined => object[key];

const decodeJson = (value: JsonValue): JsonValue => {
  if (value === null || value === true || value === false) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => decodeJson(entry));
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, decodeJson(entry)]),
    );
  }
  return value;
};

// SAFETY: JSON.parse returns JSON values, which JsonValue describes.
const parseJsonText = JSON.parse as (text: string) => JsonValue;

export const parseJson = (text: string): JsonValue => decodeJson(parseJsonText(text));

export const referenceHealth = (): StatusResult => ({
  data: { application: "healthy", dependency: "healthy" },
  message: "Reference application is live and ready.",
  observedAt,
  status: "healthy",
});

export const aggregateStatus = (results: readonly StatusResult[]): Status => {
  if (results.length === 0) {
    return "unknown";
  }
  if (results.every(({ status }) => status === "unavailable")) {
    return "unavailable";
  }
  if (results.some(({ status }) => status === "degraded")) {
    return "degraded";
  }
  if (results.every(({ status }) => status === "healthy")) {
    return "healthy";
  }
  return "unknown";
};

const isStatusResult = (route: string | StatusResult): route is StatusResult =>
  route === Object(route);

const asStatusResult = (route: string | StatusResult): StatusResult =>
  isStatusResult(route) ? route : referenceHealth();

export const referenceOverview = (
  selectedRoutes: readonly (string | StatusResult)[] = [],
): StatusResult => {
  const results = selectedRoutes.map((route) => asStatusResult(route));
  return {
    data: selectedRoutes.map((route) =>
      isStatusResult(route)
        ? { message: route.message, status: route.status }
        : { route, status: "healthy" },
    ),
    message: "Selected control-plane routes",
    observedAt,
    status: aggregateStatus(results),
  };
};

const isLogLevel = (value: JsonValue | undefined): value is ControlPlaneConfig["logLevel"] =>
  value === "debug" || value === "info" || value === "warn" || value === "error";

const asPollInterval = (value: JsonValue | undefined): number | undefined => {
  if (value === undefined || value === null || Array.isArray(value) || isJsonObject(value)) {
    return undefined;
  }
  const numeric = Number(value);
  if (numeric !== value) {
    return undefined;
  }
  return Number.isInteger(numeric) && numeric >= 1000 && numeric <= 60_000 ? numeric : undefined;
};

export const validateConfiguration = (input: JsonValue): ConfigurationValidation => {
  if (!isJsonObject(input)) {
    return { errors: { configuration: "Configuration must be a JSON object." }, valid: false };
  }
  const errors: Record<string, string> = {};
  const logLevel = readField(input, "logLevel");
  if (!isLogLevel(logLevel)) {
    errors["logLevel"] = "Must be debug, info, warn, or error.";
  }
  const interval = asPollInterval(readField(input, "pollIntervalMs"));
  if (interval === undefined) {
    errors["pollIntervalMs"] = "Must be an integer from 1000 to 60000.";
  }
  if (Object.keys(errors).length > 0 || !isLogLevel(logLevel) || interval === undefined) {
    return { errors, valid: false };
  }
  return {
    errors: {},
    valid: true,
    value: { ...input, logLevel, pollIntervalMs: interval },
  };
};

export const configPath = (root = process.cwd()): string =>
  [root, ".agent-stack/control-plane.config.json"].join("/");

export const readConfiguration = async (root = process.cwd()): Promise<ControlPlaneConfig> => {
  try {
    const { readFile } = await import("node:fs/promises");
    const parsed = parseJson(await readFile(configPath(root), "utf-8"));
    const merged = isJsonObject(parsed) ? { ...defaultConfig, ...parsed } : defaultConfig;
    const validation = validateConfiguration(merged);
    return validation.value ?? defaultConfig;
  } catch {
    return defaultConfig;
  }
};

export const writeConfiguration = async (
  input: JsonValue,
  root = process.cwd(),
): Promise<ConfigurationValidation> => {
  const validation = validateConfiguration(input);
  if (!validation.valid || validation.value === undefined) {
    return validation;
  }
  const { rename, writeFile } = await import("node:fs/promises");
  const target = configPath(root);
  const temporary = [target, ".tmp-", String(process.pid)].join("");
  await writeFile(temporary, [JSON.stringify(validation.value, null, 2), ""].join("\\n"), "utf-8");
  await rename(temporary, target);
  return validation;
};

export const configurationStatus = (
  effective: ControlPlaneConfig,
  applied: ControlPlaneConfig = defaultConfig,
): StatusResult => {
  const appliedNow = JSON.stringify(effective) === JSON.stringify(applied);
  return {
    data: { effective, source: "file" },
    message: appliedNow ? "Configuration applied" : "pending-reload",
    observedAt,
    status: appliedNow ? "healthy" : "pending",
  };
};

const redactKeys = /token|password|secret|apiKey|authorization/iu;

export const redactDiagnostics = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map((entry) => redactDiagnostics(entry));
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        redactKeys.test(name) ? "[REDACTED]" : redactDiagnostics(entry),
      ]),
    );
  }
  return value;
};

export const referenceDiagnostics = (): readonly DiagnosticRecord[] => [
  {
    name: "reference",
    redacted: true,
    status: "healthy",
    value: redactDiagnostics({
      authorization: "reference-token",
      nested: { password: "hidden" },
      service: "local",
    }),
  },
];

export const runOperation = (request: OperationRequest): OperationResult => {
  if (!request.confirmed) {
    return {
      action: request.action,
      data: { confirmed: request.confirmed },
      message: "Confirmation required",
      observedAt,
      status: "pending",
    };
  }
  if (request.simulateFailure === true) {
    return {
      action: request.action,
      data: { confirmed: request.confirmed },
      message: "Simulated operation failure",
      observedAt,
      status: "degraded",
    };
  }
  return {
    action: request.action,
    data: { confirmed: request.confirmed },
    message: [request.action, "completed"].join(" "),
    observedAt,
    status: "healthy",
  };
};

export const runSelfTest = (simulateFailure = false): SelfTestResult => ({
  checks: [
    {
      message: simulateFailure ? "Simulated failure" : "healthy",
      name: "health",
      passed: !simulateFailure,
    },
  ],
  message: simulateFailure ? "Simulated self-test failure" : "All reference contracts passed",
  observedAt,
  status: simulateFailure ? "degraded" : "healthy",
});
  `;
}

function routeRegistryFile(selection: FeatureSelection): string {
  const identifier = (id: string): string =>
    `${id.replace("control-plane-", "").replace("-", "")}Route`;
  const imports = routeIds
    .filter((id) => has(selection, id))
    .map(
      (id) =>
        `import { ${identifier(id)} } from "./routes/${id.replace("control-plane-", "")}.js";`,
    );
  const entries = routeIds
    .filter((id) => has(selection, id))
    .map((id) => `  ${identifier(id)},`)
    .join("\n");
  if (entries.length === 0) {
    return [
      'import type { RouteDefinition } from "./contracts.js";',
      "",
      "export const routeRegistry: readonly RouteDefinition[] = [];",
      "",
    ].join("\n");
  }
  return [
    'import type { RouteDefinition } from "./contracts.js";',
    ...imports,
    "",
    "export const routeRegistry: readonly RouteDefinition[] = [",
    entries,
    "];",
    "",
  ].join("\n");
}

function controlPlaneAppFile(): string {
  return text`
import { useState } from "react";

import { routeRegistry } from "./route-registry.js";

export const ControlPlaneApp = () => {
  const [active, setActive] = useState(routeRegistry[0]?.id ?? "overview");
  const route = routeRegistry.find((entry) => entry.id === active) ?? routeRegistry[0];
  return (
    <div className="control-plane" style={{ minHeight: "100vh", padding: "1rem" }}>
      <header role="banner">
        <h1>Control plane</h1>
        <p>Deterministic local reference control plane</p>
      </header>
      <div
        style={{ display: "grid", gap: "1rem", gridTemplateColumns: "minmax(10rem, 16rem) 1fr" }}
      >
        <nav aria-label="Control-plane navigation">
          <ul>
            {routeRegistry.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-current={entry.id === active ? "page" : undefined}
                  onClick={() => {
                    setActive(entry.id);
                  }}
                >
                  {entry.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <main tabIndex={-1}>
          {route === undefined ? <p>No routes selected.</p> : route.render()}
        </main>
      </div>
    </div>
  );
};
  `;
}

function overviewFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";

import { referenceOverview } from "../adapters/reference.js";

export const overviewRoute: RouteDefinition = {
  id: "overview",
  label: "Overview",
  render: () => (
    <section>
      <h2>Overview</h2>
      <p>{referenceOverview().message}</p>
      <output>Status: {referenceOverview().status}</output>
    </section>
  ),
  result: referenceOverview,
};
  `;
}

function healthFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";

import { referenceHealth } from "../adapters/reference.js";

export const healthRoute: RouteDefinition = {
  id: "health",
  label: "Health",
  render: () => (
    <section>
      <h2>Health</h2>
      <p>{referenceHealth().message}</p>
      <output>Status: {referenceHealth().status}</output>
    </section>
  ),
  result: referenceHealth,
};
  `;
}

function configurationFile(): string {
  return text`
import { useEffect, useState } from "react";

import type { JsonValue, RouteDefinition } from "../contracts.js";

import { parseJson } from "../adapters/reference.js";

const ConfigurationPanel = () => {
  const [configuration, setConfiguration] = useState<JsonValue>(null);
  useEffect(() => {
    const load = async (): Promise<void> => {
      const response = await fetch("/__control-plane/config");
      const payload = parseJson(JSON.stringify(await response.json()));
      setConfiguration(payload);
    };
    void load();
  }, []);
  return (
    <section>
      <h2>Configuration</h2>
      <p>Source: file</p>
      <p>Reload applies validated values.</p>
      <pre>{JSON.stringify(configuration, null, 2)}</pre>
    </section>
  );
};

export const configurationRoute: RouteDefinition = {
  id: "configuration",
  label: "Configuration",
  render: () => <ConfigurationPanel />,
  result: () => ({
    message: "Configuration source: file",
    observedAt: "1970-01-01T00:00:00.000Z",
    status: "pending",
  }),
};
  `;
}

function operationsFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";

import { referenceHealth } from "../adapters/reference.js";

export const operationsRoute: RouteDefinition = {
  id: "operations",
  label: "Operations",
  render: () => (
    <section>
      <h2>Operations</h2>
      <p>{referenceHealth().message}</p>
      <output>Status: {referenceHealth().status}</output>
    </section>
  ),
  result: referenceHealth,
};
  `;
}

function diagnosticsFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";

import { referenceDiagnostics } from "../adapters/reference.js";

export const diagnosticsRoute: RouteDefinition = {
  id: "diagnostics",
  label: "Diagnostics",
  render: () => (
    <section>
      <h2>Diagnostics</h2>
      <p>Redacted values are shown as [REDACTED].</p>
      <pre>{JSON.stringify(referenceDiagnostics(), null, 2)}</pre>
    </section>
  ),
  result: () => ({
    message: "Redacted diagnostics",
    observedAt: "1970-01-01T00:00:00.000Z",
    status: "healthy",
  }),
};
  `;
}

function selfTestFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";

import { referenceHealth } from "../adapters/reference.js";

export const selftestRoute: RouteDefinition = {
  id: "self-test",
  label: "Self-test",
  render: () => (
    <section>
      <h2>Self-test</h2>
      <p>{referenceHealth().message}</p>
      <output>Status: {referenceHealth().status}</output>
    </section>
  ),
  result: referenceHealth,
};
  `;
}

function commandsFile(): string {
  return text`
import { runOperation, runSelfTest } from "./adapters/reference.js";

export const runSmoke = (arguments_: readonly string[]): number => {
  const [command = "health", ...rest] = arguments_;
  if (command === "operations") {
    const [action] = rest;
    if (action !== "refresh" && action !== "rebuild") {
      return 2;
    }
    const result = runOperation({
      action,
      confirmed: rest.includes("--confirm"),
      simulateFailure: rest.includes("--simulate-failure"),
    });
    process.stdout.write([JSON.stringify(result), ""].join("\\n"));
    return result.status === "degraded" ? 1 : 0;
  }
  if (command === "self-test") {
    if (rest.some((name) => name !== "--simulate-failure")) {
      return 2;
    }
    process.stdout.write(
      [JSON.stringify(runSelfTest(rest.includes("--simulate-failure"))), ""].join("\\n"),
    );
    return 0;
  }
  if (command === "health") {
    process.stdout.write(
      [JSON.stringify({ observedAt: "1970-01-01T00:00:00.000Z", status: "healthy" }), ""].join(
        "\\n",
      ),
    );
    return 0;
  }
  return 2;
};
  `;
}

function smokeFile(): string {
  return text`
import { runSmoke } from "../src/control-plane/commands.js";

process.exitCode = runSmoke(process.argv.slice(2));
  `;
}
