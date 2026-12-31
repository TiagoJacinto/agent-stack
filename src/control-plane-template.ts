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
    "src/App.tsx": text`
      import { ControlPlaneApp } from "./control-plane/ControlPlaneApp";

      export function App() {
        return <ControlPlaneApp />;
      }
    `,
    "src/control-plane/contracts.ts": contractsFile(),
    "src/control-plane/adapters/reference.ts": referenceFile(),
    "src/control-plane/route-registry.ts": routeRegistryFile(selection),
    "src/control-plane/ControlPlaneApp.tsx": controlPlaneAppFile(),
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
  if (has(selection, "testing-library") && has(selection, "control-plane-template")) {
    dependencies.vitest = "^4.1.0";
    dependencies["@testing-library/jest-dom"] = "^6.6.3";
    dependencies["@testing-library/react"] = "^16.3.0";
    dependencies["@testing-library/user-event"] = "^14.6.1";
    dependencies.jsdom = "^26.1.0";
  }
  if (has(selection, "axe-checks") && has(selection, "control-plane-template")) {
    dependencies["axe-core"] = "^4.10.2";
    dependencies["vitest-axe"] = "^0.1.0";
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
  if (has(selection, "testing-library") && has(selection, "control-plane-template")) {
    files["tests/component.test.tsx"] = text`
      // @vitest-environment jsdom
      import { render, screen } from "@testing-library/react";
      import { describe, expect, it } from "vitest";

      import { App } from "../src/App";

      describe("generated component", () => {
        it("renders the control-plane landmark", () => {
          render(<App />);
          expect(screen.getByRole("banner")).toBeTruthy();
        });
      });
    `;
  }
  if (has(selection, "axe-checks")) {
    files["tests/a11y.test.tsx"] = text`
      // @vitest-environment jsdom
      import { render } from "@testing-library/react";
      import { expect, it } from "vitest";
      import { axe } from "vitest-axe";

      import { App } from "../src/App";

      it("has no obvious accessibility violations", async () => {
        const { container } = render(<App />);
        expect((await axe(container)).violations).toHaveLength(0);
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
            import { clsx, type ClassValue } from "clsx";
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
export interface StatusResult {
  readonly status: Status;
  readonly observedAt: string;
  readonly message: string;
  readonly data?: unknown;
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
  readonly [key: string]: unknown;
}
export interface ConfigurationValidation {
  readonly valid: boolean;
  readonly errors: Readonly<Record<string, string>>;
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
  readonly status: Status;
  readonly value: unknown;
  readonly redacted: boolean;
}
export interface SelfTestResult extends StatusResult {
  readonly checks: readonly {
    readonly name: string;
    readonly passed: boolean;
    readonly message: string;
  }[];
}
  `;
}

function referenceFile(): string {
  return text`
import {
  observedAt,
  type ConfigurationValidation,
  type ControlPlaneConfig,
  type DiagnosticRecord,
  type OperationRequest,
  type OperationResult,
  type SelfTestResult,
  type Status,
  type StatusResult,
} from "../contracts.js";

export const defaultConfig: ControlPlaneConfig = { logLevel: "info", pollIntervalMs: 5000 };
export const referenceHealth = (): StatusResult => ({
  status: "healthy",
  observedAt,
  message: "Reference application is live and ready.",
  data: { application: "healthy", dependency: "healthy" },
});
export const aggregateStatus = (results: readonly StatusResult[]): Status =>
  results.length === 0
    ? "unknown"
    : results.every(({ status }) => status === "unavailable")
      ? "unavailable"
      : results.some(({ status }) => status === "degraded")
        ? "degraded"
        : results.every(({ status }) => status === "healthy")
          ? "healthy"
          : "unknown";
export const referenceOverview = (
  selectedRoutes: readonly (string | StatusResult)[] = [],
): StatusResult => {
  const results = selectedRoutes.map((route) =>
    typeof route === "string" ? referenceHealth() : route,
  );
  return {
    status: aggregateStatus(results),
    observedAt,
    message: "Selected control-plane routes",
    data: selectedRoutes.map((route) =>
      typeof route === "string" ? { route, status: "healthy" } : route,
    ),
  };
};
export const validateConfiguration = (input: unknown): ConfigurationValidation => {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return { valid: false, errors: { configuration: "Configuration must be a JSON object." } };
  const value = input as Record<string, unknown>;
  const errors: Record<string, string> = {};
  if (!(["debug", "info", "warn", "error"] as readonly unknown[]).includes(value.logLevel))
    errors.logLevel = "Must be debug, info, warn, or error.";
  if (
    typeof value.pollIntervalMs !== "number" ||
    !Number.isInteger(value.pollIntervalMs) ||
    value.pollIntervalMs < 1000 ||
    value.pollIntervalMs > 60000
  )
    errors.pollIntervalMs = "Must be an integer from 1000 to 60000.";
  return Object.keys(errors).length > 0
    ? { valid: false, errors }
    : { valid: true, errors: {}, value: value as ControlPlaneConfig };
};
export const configPath = (root = process.cwd()): string =>
  root + "/.agent-stack/control-plane.config.json";
export const readConfiguration = async (root = process.cwd()): Promise<ControlPlaneConfig> => {
  try {
    const { readFile } = await import("node:fs/promises");
    return {
      ...defaultConfig,
      ...(JSON.parse(await readFile(configPath(root), "utf8")) as Record<string, unknown>),
    } as ControlPlaneConfig;
  } catch {
    return defaultConfig;
  }
};
export const writeConfiguration = async (
  input: unknown,
  root = process.cwd(),
): Promise<ConfigurationValidation> => {
  const validation = validateConfiguration(input);
  if (!validation.valid || validation.value === undefined) return validation;
  const { rename, writeFile } = await import("node:fs/promises");
  const target = configPath(root);
  const temporary = target + ".tmp-" + process.pid;
  await writeFile(temporary, JSON.stringify(validation.value, null, 2) + "\\n", "utf8");
  await rename(temporary, target);
  return validation;
};
export const configurationStatus = (
  effective: ControlPlaneConfig,
  applied: ControlPlaneConfig = defaultConfig,
): StatusResult => ({
  status: JSON.stringify(effective) === JSON.stringify(applied) ? "healthy" : "pending",
  observedAt,
  message:
    JSON.stringify(effective) === JSON.stringify(applied)
      ? "Configuration applied"
      : "pending-reload",
  data: { source: "file", effective },
});
const redactKeys = /token|password|secret|apiKey|authorization/i;
export const redactDiagnostics = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map((entry) => redactDiagnostics(entry))
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value).map(([name, entry]) => [
            name,
            redactKeys.test(name) ? "[REDACTED]" : redactDiagnostics(entry),
          ]),
        )
      : value;
export const referenceDiagnostics = (): readonly DiagnosticRecord[] => [
  {
    name: "reference",
    status: "healthy",
    value: redactDiagnostics({
      service: "local",
      authorization: "reference-token",
      nested: { password: "hidden" },
    }),
    redacted: true,
  },
];
export const runOperation = (request: OperationRequest): OperationResult => ({
  action: request.action,
  status: !request.confirmed ? "pending" : request.simulateFailure ? "degraded" : "healthy",
  observedAt,
  message: !request.confirmed
    ? "Confirmation required"
    : request.simulateFailure
      ? "Simulated operation failure"
      : request.action + " completed",
  data: { confirmed: request.confirmed },
});
export const runSelfTest = (simulateFailure = false): SelfTestResult => ({
  status: simulateFailure ? "degraded" : "healthy",
  observedAt,
  message: simulateFailure ? "Simulated self-test failure" : "All reference contracts passed",
  checks: [
    {
      name: "health",
      passed: !simulateFailure,
      message: simulateFailure ? "Simulated failure" : "healthy",
    },
  ],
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

export function ControlPlaneApp() {
  const [active, setActive] = useState(routeRegistry[0]?.id ?? "overview");
  const route = routeRegistry.find((entry) => entry.id === active) ?? routeRegistry[0];
  return (
    <div className="control-plane" style={{ minHeight: "100vh", padding: "1rem" }}>
      <header role="banner">
        <h1>Control plane</h1>
        <p>Deterministic local reference control plane</p>
      </header>
      <div
        style={{ display: "grid", gridTemplateColumns: "minmax(10rem, 16rem) 1fr", gap: "1rem" }}
      >
        <nav aria-label="Control-plane navigation">
          <ul>
            {routeRegistry.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-current={entry.id === active ? "page" : undefined}
                  onClick={() => setActive(entry.id)}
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
}
  `;
}

function overviewFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";
import { referenceOverview } from "../adapters/reference.js";
export const overviewRoute: RouteDefinition = {
  id: "overview" as RouteDefinition["id"],
  label: "Overview",
  result: referenceOverview,
  render: () => (
    <section>
      <h2>Overview</h2>
      <p>{referenceOverview().message}</p>
      <output>Status: {referenceOverview().status}</output>
    </section>
  ),
};
  `;
}

function healthFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";
import { referenceHealth } from "../adapters/reference.js";
export const healthRoute: RouteDefinition = {
  id: "health" as RouteDefinition["id"],
  label: "Health",
  result: referenceHealth,
  render: () => (
    <section>
      <h2>Health</h2>
      <p>{referenceHealth().message}</p>
      <output>Status: {referenceHealth().status}</output>
    </section>
  ),
};
  `;
}

function configurationFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";
import { useEffect, useState } from "react";
function ConfigurationPanel() {
  const [configuration, setConfiguration] = useState<unknown>(null);
  useEffect(() => {
    void fetch("/__control-plane/config")
      .then((response) => response.json() as Promise<unknown>)
      .then(setConfiguration);
  }, []);
  return (
    <section>
      <h2>Configuration</h2>
      <p>Source: file</p>
      <p>Reload applies validated values.</p>
      <pre>{JSON.stringify(configuration, null, 2)}</pre>
    </section>
  );
}
export const configurationRoute: RouteDefinition = {
  id: "configuration",
  label: "Configuration",
  result: () => ({
    status: "pending",
    observedAt: "1970-01-01T00:00:00.000Z",
    message: "Configuration source: file",
  }),
  render: () => <ConfigurationPanel />,
};
  `;
}

function operationsFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";
import { referenceHealth } from "../adapters/reference.js";
export const operationsRoute: RouteDefinition = {
  id: "operations" as RouteDefinition["id"],
  label: "Operations",
  result: referenceHealth,
  render: () => (
    <section>
      <h2>Operations</h2>
      <p>{referenceHealth().message}</p>
      <output>Status: {referenceHealth().status}</output>
    </section>
  ),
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
  result: () => ({
    status: "healthy",
    observedAt: "1970-01-01T00:00:00.000Z",
    message: "Redacted diagnostics",
  }),
  render: () => (
    <section>
      <h2>Diagnostics</h2>
      <p>Redacted values are shown as [REDACTED].</p>
      <pre>{JSON.stringify(referenceDiagnostics(), null, 2)}</pre>
    </section>
  ),
};
  `;
}

function selfTestFile(): string {
  return text`
import type { RouteDefinition } from "../contracts.js";
import { referenceHealth } from "../adapters/reference.js";
export const selftestRoute: RouteDefinition = {
  id: "self-test" as RouteDefinition["id"],
  label: "Self-test",
  result: referenceHealth,
  render: () => (
    <section>
      <h2>Self-test</h2>
      <p>{referenceHealth().message}</p>
      <output>Status: {referenceHealth().status}</output>
    </section>
  ),
};
  `;
}

function commandsFile(): string {
  return text`
import { runOperation, runSelfTest } from "./adapters/reference.js";
export const runSmoke = (arguments_: readonly string[]): number => {
  const [command = "health", ...rest] = arguments_;
  if (command === "operations") {
    const action = rest[0];
    if (action !== "refresh" && action !== "rebuild") return 2;
    const result = runOperation({
      action,
      confirmed: rest.includes("--confirm"),
      simulateFailure: rest.includes("--simulate-failure"),
    });
    process.stdout.write(JSON.stringify(result) + "\\n");
    return result.status === "degraded" ? 1 : 0;
  }
  if (command === "self-test") {
    if (rest.some((name) => name !== "--simulate-failure")) return 2;
    process.stdout.write(JSON.stringify(runSelfTest(rest.includes("--simulate-failure"))) + "\\n");
    return 0;
  }
  if (command === "health") {
    process.stdout.write(
      JSON.stringify({ status: "healthy", observedAt: "1970-01-01T00:00:00.000Z" }) + "\\n",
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
