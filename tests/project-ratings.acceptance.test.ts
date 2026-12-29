import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vitest";

import minimumPresetFiles from "./fixtures/minimum-preset-files.json" with { type: "json" };

// Names these scenarios fix for the implementation:
//   starters    the modules imported or replaced in `mistakes` below
const feature = await loadFeature("features/project-ratings.feature");
const executeFile = promisify(execFile);

type Result = { code: number | null; stdout: string; stderr: string };
type Mistake = { file: string; content: string };

const pnpm = ["exec", "--yes", "pnpm@10.11.0", "--"];

const mistakes: Record<string, Mistake> = {
  "two different kinds of ID are swapped in a call": {
    file: "src/mistake.ts",
    content: `import { orderId, userId, type OrderId, type UserId } from "./ids.js";

const assign = (user: UserId, order: OrderId): string => \`\${user}:\${order}\`;

export const assigned = assign(orderId("order-1"), userId("user-1"));
`,
  },
  "a promise is neither awaited nor handled": {
    file: "src/mistake.ts",
    content: `const save = async (value: string): Promise<string> => {
  await Promise.resolve();
  return value;
};

export const run = (): void => {
  save("draft");
};
`,
  },
  "one declared failure is not handled": {
    file: "src/mistake.ts",
    content: `import { matchError } from "./result.js";

type VoteError = { readonly _tag: "PollClosed" } | { readonly _tag: "PollNotFound" };

export const explain = (error: VoteError): string =>
  matchError(error, { PollClosed: () => "The poll is closed." });
`,
  },
  "a rule breaks only for an input no example test covers": {
    file: "src/ranking.ts",
    content: `export interface Entry {
  readonly phrase: string;
  readonly count: number;
}

const byRank = (a: Entry, b: Entry): number =>
  b.count - a.count || (a.phrase < b.phrase ? -1 : a.phrase > b.phrase ? 1 : 0);

export const rank = (entries: readonly Entry[]): readonly Entry[] => {
  const ranked = [...entries].sort(byRank);
  return ranked.length > 4 ? ranked.slice(0, -1) : ranked;
};
`,
  },
  "a transition the model forbids is allowed": {
    file: "src/poll.ts",
    content: `export type PollState = "draft" | "open" | "closed";
export type PollEvent = "open" | "close";

export const transition = (state: PollState, event: PollEvent): PollState => {
  if (event === "open") return "open";
  return state === "open" ? "closed" : state;
};
`,
  },
  "the assertions are removed from the starter tests": {
    file: "tests/index.test.ts",
    content: `import { it } from "vitest";

import { greet } from "../src/index.js";

it("creates a greeting", () => {
  greet("developer");
});
`,
  },
};

function run(args: readonly string[], cwd: string, input = ""): Promise<Result> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [resolve("dist/cli.js"), ...args], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = { stdout: "", stderr: "" };
    const timer = setTimeout(() => child.kill(), 10_000);
    child.stdout.on("data", (chunk: Buffer) => (output.stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output.stderr += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      resolveResult({ code, ...output });
    });
    child.stdin.end(input);
  });
}

async function script(project: string, args: readonly string[]): Promise<Result> {
  try {
    const { stdout, stderr } = await executeFile("npm", [...pnpm, ...args], {
      cwd: project,
      timeout: 150_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: "1" },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

describeFeature(feature, ({ Scenario, ScenarioOutline, BeforeEachScenario, AfterEachScenario }) => {
  let workspace: string;
  let project: string;
  let result: Result;

  BeforeEachScenario(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-stack-ratings-"));
  });
  AfterEachScenario(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const emptyWorkspace = async (): Promise<void> => {
    expect(await readdir(workspace)).toEqual([]);
  };
  const create = async (name: string, ...args: string[]): Promise<void> => {
    project = join(workspace, name);
    result = await run(["--name", name, "--no-interactive", ...args], workspace);
  };
  const created = (): void => expect(result.code, result.stderr).toBe(0);

  ScenarioOutline(
    "A selected check passes on the new project and catches its mistake",
    ({ Given, When, Then }, example) => {
      let mistake: Mistake;
      Given("an empty workspace for a new project", emptyWorkspace);
      When('I create "<project>" non-interactively with the "<feature>" feature', async () => {
        await create(example.project, "--features", example.feature);
        created();
      });
      Then('installing dependencies and running "<command>" succeeds', async () => {
        const install = await script(project, ["install"]);
        expect(install.code, install.stdout + install.stderr).toBe(0);
        const passed = await script(project, ["run", example.command]);
        expect(passed.code, passed.stdout + passed.stderr).toBe(0);
      });
      When('I introduce this mistake: "<mistake>"', async () => {
        mistake = mistakes[example.mistake]!;
        await writeFile(join(project, mistake.file), mistake.content);
      });
      Then('running "<command>" fails and names the mistake\'s file', async () => {
        const failed = await script(project, ["run", example.command]);
        expect(failed.code).not.toBe(0);
        expect(failed.stdout + failed.stderr).toContain(mistake.file);
      });
    },
  );

  Scenario("Run mutation testing in GitHub Actions", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When(
      'I create "mutation-ci" non-interactively with the "mutation-testing,github-actions" features',
      async () => {
        await create("mutation-ci", "--features", "mutation-testing,github-actions");
        created();
      },
    );
    Then('the GitHub Actions workflow runs the "mutation" script', async () => {
      expect(await readFile(join(project, ".github/workflows/ci.yml"), "utf8")).toMatch(
        /run: pnpm (run )?mutation\b/,
      );
    });
    And('the "mutation" script fails when the mutation score is below 60', async () => {
      expect(await readFile(join(project, "stryker.config.mjs"), "utf8")).toMatch(/break: 60\b/);
    });
  });

  Scenario("Leave the Minimum preset unchanged", ({ Given, When, Then }) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When('I create "minimum-project" non-interactively with the Minimum preset', async () => {
      await create("minimum-project", "--preset", "minimum");
      created();
    });
    Then(
      "the generated project has the same features and checks as before ratings were added",
      async () => {
        const paths = Object.keys(minimumPresetFiles);
        const contents = await Promise.all(
          paths.map((path) => readFile(join(project, path), "utf8")),
        );
        expect(Object.fromEntries(paths.map((path, index) => [path, contents[index]]))).toEqual(
          minimumPresetFiles,
        );
        const written = await readdir(project, { recursive: true, withFileTypes: true });
        expect(written.filter((entry) => entry.isFile())).toHaveLength(paths.length);
      },
    );
  });
});
