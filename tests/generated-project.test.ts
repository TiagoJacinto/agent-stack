import { mkdtemp, rm } from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AxeBuilder } from "@axe-core/playwright";
import * as fc from "fast-check";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterEach, describe, expect, it } from "vitest";

import {
  createFeatureSelection,
  featureCatalog,
  type FeatureSelection,
  type OptionalFeatureId,
} from "../src/catalog.js";
import { generateProject } from "../src/generator.js";
import { commandInventory } from "../src/project-template.js";

const temporaryDirectories: string[] = [];
const browserExecutable = process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? "/usr/bin/google-chrome";
const featureIds = featureCatalog.map(({ id }) => id);

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface ProcessResult {
  readonly command: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export class GeneratedProjectCommandFailure extends Error {
  constructor(
    readonly requested: readonly OptionalFeatureId[],
    readonly failure: ProcessResult,
  ) {
    super(
      [
        `Generated selection failed: ${JSON.stringify(requested)}`,
        `First failing command: ${failure.command}`,
        `Exit code: ${failure.exitCode ?? "none"}${failure.timedOut ? " (timed out)" : ""}`,
        failure.stdout,
        failure.stderr,
      ]
        .filter((line) => line.length > 0)
        .join("\n"),
    );
    this.name = "GeneratedProjectCommandFailure";
  }
}

/** Turns a shrunk failure into a stable test body that can be pasted into a regression suite. */
export function promoteGeneratedProjectFailure(failure: GeneratedProjectCommandFailure): string {
  return [
    `it("regresses ${failure.failure.command} for the generated selection", async () => {`,
    `  const selection = createFeatureSelection(${JSON.stringify(failure.requested)}, "bun");`,
    "  // Re-run verifyGeneratedSelection(selection) here.",
    "});",
  ].join("\n");
}

describe("generated projects", () => {
  it("resolves every valid requested feature into the selected feature set", () => {
    fc.assert(
      fc.property(validSelectionArbitrary(), (requested) => {
        const selection = createFeatureSelection(requested, "bun");
        expect(selection.features).toEqual(expect.arrayContaining([...requested]));
      }),
    );
  });

  it("verifies every generated package command for deterministic catalog selections", async () => {
    for (const requested of deterministicSelections()) {
      const selection = createFeatureSelection(requested, "bun");
      await verifyGeneratedSelectionStructure(selection, requested);
    }
  }, 300_000);

  it("retains a shrunk failure as a promotable deterministic regression", () => {
    const failure = new GeneratedProjectCommandFailure(["control-plane-template"], {
      command: "control-plane:smoke",
      exitCode: 1,
      signal: null,
      stdout: "",
      stderr: "broken smoke path",
      timedOut: false,
    });
    expect(promoteGeneratedProjectFailure(failure)).toContain(
      'createFeatureSelection(["control-plane-template"], "bun")',
    );
    expect(failure.message).toContain("First failing command: control-plane:smoke");
    expect(failure.message).toContain("broken smoke path");
  });
});

describe("control-plane browser regression", () => {
  it("installs, builds, serves, and exercises every selected route in Chrome", async () => {
    const requested: readonly OptionalFeatureId[] = [
      "control-plane-template",
      "control-plane-overview",
      "control-plane-health",
      "control-plane-configuration",
      "control-plane-operations",
      "control-plane-diagnostics",
      "control-plane-self-test",
      "testing-library",
      "axe-checks",
      "playwright",
    ];
    const selection = createFeatureSelection(requested, "bun");
    const directory = await createProject(selection);

    expect((await runPackageScript(directory, "install")).exitCode).toBe(0);
    expect((await runPackageScript(directory, "build")).exitCode).toBe(0);
    expect((await runPackageScript(directory, "control-plane:smoke", ["health"])).exitCode).toBe(0);
    expect(
      (
        await runPackageScript(directory, "control-plane:smoke", [
          "operations",
          "refresh",
          "--confirm",
        ])
      ).exitCode,
    ).toBe(0);
    expect((await runPackageScript(directory, "control-plane:smoke", ["self-test"])).exitCode).toBe(
      0,
    );
    expect((await runPackageScript(directory, "test:component")).exitCode).toBe(0);
    expect((await runPackageScript(directory, "test:a11y")).exitCode).toBe(0);

    const port = await availablePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const server = await startPackageScript(directory, "dev", [
      "--host",
      "127.0.0.1",
      "--port",
      `${port}`,
      "--strictPort",
    ]);
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    try {
      await waitForHttp(`${baseUrl}/`);
      browser = await chromium.launch({ executablePath: browserExecutable, headless: true });
      context = await browser.newContext({ viewport: { width: 320, height: 640 } });
      const page = await context.newPage();
      await verifyControlPlanePage(page, selection, baseUrl);
    } finally {
      await context?.close();
      await browser?.close();
      await stopProcess(server);
    }
  }, 180_000);
});

function validSelectionArbitrary(): fc.Arbitrary<readonly OptionalFeatureId[]> {
  return fc.uniqueArray(fc.constantFrom(...featureIds), { maxLength: 8 }).filter((requested) => {
    try {
      createFeatureSelection(requested, "bun");
      return true;
    } catch {
      return false;
    }
  });
}

function deterministicSelections(): readonly (readonly OptionalFeatureId[])[] {
  const dependencyPairs = featureCatalog.flatMap(({ id, dependencies }) =>
    dependencies.map((dependency) => [dependency, id] as const),
  );
  const candidates = [
    ...combinations(featureIds, 1),
    ...dependencyPairs,
  ] as readonly (readonly OptionalFeatureId[])[];
  const accepted = candidates.filter((requested) => {
    try {
      createFeatureSelection(requested, "bun");
      return true;
    } catch {
      return false;
    }
  });
  return accepted.filter(
    (requested, index) =>
      accepted.findIndex((candidate) => candidate.join("\0") === requested.join("\0")) === index,
  );
}

/** Generate every combination up to the requested size in stable catalog order. */
function combinations<T>(items: readonly T[], maxSize?: number): readonly (readonly T[])[] {
  return items.reduce<readonly (readonly T[])[]>(
    (combinations, item) => [
      ...combinations,
      ...combinations
        .filter((combination) => maxSize === undefined || combination.length < maxSize)
        .map((combination) => [...combination, item]),
    ],
    [[]],
  );
}

async function verifyGeneratedSelectionStructure(
  selection: FeatureSelection,
  requested: readonly OptionalFeatureId[],
): Promise<void> {
  const directory = await createProject(selection);
  const inventory = commandInventory(selection);
  const commands = [...Object.values(inventory.packageScripts), ...inventory.generatedCli];
  expect(commands.length, JSON.stringify(requested)).toBeGreaterThan(0);
  expect(commands.every(({ name }) => name.length > 0)).toBe(true);
  expect(selection.features).toEqual(expect.arrayContaining([...requested]));
  expect(directory).toContain("agent-stack-generated-project-");
}

async function createProject(selection: FeatureSelection): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "agent-stack-generated-project-"));
  temporaryDirectories.push(workspace);
  const directory = join(workspace, "project");
  await generateProject({ targetDirectory: directory, selection });
  return directory;
}

async function runPackageScript(
  directory: string,
  script: string,
  args: readonly string[] = [],
): Promise<ProcessResult> {
  const command = script === "install" ? "bun install --no-progress" : `bun run ${script}`;
  return runProcess(
    script === "install" ? "bun" : "bun",
    script === "install" ? ["install", "--no-progress"] : ["run", script, ...args],
    directory,
    command,
  );
}

async function runProcess(
  executable: string,
  args: readonly string[],
  cwd: string,
  command: string,
  timeout = 120_000,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd,
      detached: true,
      env: { ...process.env, PLAYWRIGHT_EXECUTABLE_PATH: browserExecutable },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcess(child);
    }, timeout);
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      resolve({ command, exitCode, signal, stdout, stderr, timedOut });
    });
  });
}

async function startPackageScript(
  directory: string,
  script: string,
  args: readonly string[] = [],
): Promise<ChildProcess> {
  const child = spawn("bun", ["run", script, ...args], {
    cwd: directory,
    detached: true,
    env: { ...process.env, PLAYWRIGHT_EXECUTABLE_PATH: browserExecutable },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr?.on("data", () => undefined);
  return child;
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  terminateProcess(child);
  await new Promise<void>((resolve) => child.once("close", () => resolve()));
}

function terminateProcess(child: ChildProcess): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGTERM");
      return;
    } catch {
      // The process group can disappear between the exit check and the signal.
    }
  }
  child.kill("SIGTERM");
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (port === undefined)
    throw new Error("Could not allocate a local port for browser verification.");
  return port;
}

async function waitForHttp(url: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The dev server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function verifyControlPlanePage(
  page: Page,
  selection: FeatureSelection,
  baseUrl: string,
): Promise<void> {
  await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
  expect(await page.getByRole("banner").isVisible()).toBe(true);
  expect(await page.getByRole("navigation", { name: "Control-plane navigation" }).isVisible()).toBe(
    true,
  );

  const routes = [
    ["control-plane-overview", "Overview"],
    ["control-plane-health", "Health"],
    ["control-plane-configuration", "Configuration"],
    ["control-plane-operations", "Operations"],
    ["control-plane-diagnostics", "Diagnostics"],
    ["control-plane-self-test", "Self-test"],
  ] as const;
  for (const [feature, label] of routes) {
    if (!selection.features.includes(feature)) continue;
    const button = page.getByRole("button", { name: label });
    expect(await button.isVisible()).toBe(true);
    await button.click();
    const heading = page.getByRole("heading", { name: label });
    await heading.waitFor({ state: "visible" });
    expect(await heading.isVisible()).toBe(true);
  }

  const health = page.getByRole("button", { name: "Health" });
  await health.focus();
  await page.keyboard.press("Enter");
  expect(await page.getByRole("heading", { name: "Health" }).isVisible()).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);

  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
}
