import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vitest";

import minimumPresetFiles from "./fixtures/minimum-preset-files.json" with { type: "json" };

// Names these scenarios fix for the implementation:
//   options     --danger, --complexity, --vagueness, --exposure (0-10 or none, low, medium, high, max)
//               --without <comma-separated features> declines suggestions
//   manifest    ratings: { danger: 8 }, suggestions: [{ id, rating, value, accepted }]
//   starters    the modules imported or replaced in `mistakes` below
// Suggestions that are agent instructions rather than features appear in AGENTS.md under their own name.
const feature = await loadFeature("features/project-ratings.feature");
const executeFile = promisify(execFile);

type Result = { code: number | null; stdout: string; stderr: string };
type Suggestion = { id: string; rating: string; value: number; accepted: boolean };
type Manifest = {
  features: string[];
  ratings?: Record<string, number>;
  suggestions?: Suggestion[];
};
type Mistake = { file: string; content: string };

const instructions = [
  "independent review",
  "example scenarios",
  "human checkpoint",
  "hostile-input tests",
];
const levels: Record<string, number> = { none: 0, low: 2.5, medium: 5, high: 7.5, max: 10 };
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

const readManifest = async (project: string): Promise<Manifest> =>
  JSON.parse(await readFile(join(project, ".agent-stack/manifest.json"), "utf8"));

const names = (list: string): string[] =>
  list
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "none");

async function includes(project: string, name: string): Promise<boolean> {
  if (!instructions.includes(name)) return (await readManifest(project)).features.includes(name);
  if (!(await readdir(project)).includes("AGENTS.md")) return false;
  return (await readFile(join(project, "AGENTS.md"), "utf8")).toLowerCase().includes(name);
}

const promptsIn = (stdout: string): string[] =>
  [...stdout.matchAll(/[^\n:\]]*\[[^\]\n]*\]: /g)].map(([prompt]) => prompt.trim());

// The CLI reads piped answers in order, so replay until every prompt has the answer chosen for it.
// This keeps the scenarios independent of where the rating questions appear.
async function converse(
  workspace: string,
  name: string,
  answer: (prompt: string) => string,
  attempt = 0,
  answers: readonly string[] = [],
): Promise<{ result: Result; project: string }> {
  const cwd = await mkdtemp(join(workspace, "run-"));
  const result = await run(["--name", name], cwd, `${answers.join("\n")}\n`);
  const next = promptsIn(result.stdout).map(answer);
  if (attempt >= 8 || JSON.stringify(next) === JSON.stringify(answers)) {
    return { result, project: join(cwd, name) };
  }
  return converse(workspace, name, answer, attempt + 1, next);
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

  ScenarioOutline("Suggest checks from one rating", ({ Given, When, Then, And }, example) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When(
      'I create "rated-project" non-interactively with "<rating>" set to "<value>"',
      async () => {
        await create("rated-project", `--${example.rating}`, example.value);
        created();
      },
    );
    Then('the generated project includes "<included>"', async () => {
      const wanted = names(example.included);
      const present = await Promise.all(wanted.map((name) => includes(project, name)));
      expect(wanted.filter((_, index) => !present[index])).toEqual([]);
    });
    And('the generated project does not include "<not included>"', async () => {
      const unwanted = names(example["not included"]);
      const present = await Promise.all(unwanted.map((name) => includes(project, name)));
      expect(unwanted.filter((_, index) => present[index])).toEqual([]);
    });
    And('the command explains each suggestion by naming "<rating>" and its value', async () => {
      const value = levels[example.value] ?? Number(example.value);
      const lines = result.stdout.split("\n");
      const explained = names(example.included).filter((name) =>
        lines.some((line) => line.includes(name) && line.includes(`${example.rating} ${value}`)),
      );
      expect(explained).toEqual(names(example.included));
    });
  });

  Scenario("Keep ratings separate", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When(
      'I create "separate-ratings" non-interactively with danger 2 and vagueness 9',
      async () => {
        await create("separate-ratings", "--danger", "2", "--vagueness", "9");
        created();
      },
    );
    Then("the project manifest records danger 2 and vagueness 9 as separate ratings", async () => {
      expect((await readManifest(project)).ratings).toEqual({ danger: 2, vagueness: 9 });
    });
    And("the project manifest records which rating suggested each check", async () => {
      expect((await readManifest(project)).suggestions).toEqual([
        { id: "example scenarios", rating: "vagueness", value: 9, accepted: true },
        { id: "human checkpoint", rating: "vagueness", value: 9, accepted: true },
      ]);
    });
    And("neither the command output nor the project contains a combined score", async () => {
      const written = await Promise.all(
        [".agent-stack/manifest.json", "README.md", "AGENTS.md"].map((file) =>
          readFile(join(project, file), "utf8"),
        ),
      );
      expect([result.stdout, ...written].join("\n")).not.toMatch(
        /\b(score|combined rating|overall rating|total risk)\b/i,
      );
    });
  });

  Scenario("Decline a suggested check without prompts", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When(
      'I create "declined-check" non-interactively with danger 8 and without "mutation-testing"',
      async () => {
        await create("declined-check", "--danger", "8", "--without", "mutation-testing");
        created();
      },
    );
    Then('the generated project does not include "mutation-testing"', async () => {
      expect((await readManifest(project)).features).not.toContain("mutation-testing");
    });
    And('the project manifest records "mutation-testing" as a declined suggestion', async () => {
      expect((await readManifest(project)).suggestions).toContainEqual({
        id: "mutation-testing",
        rating: "danger",
        value: 8,
        accepted: false,
      });
    });
  });

  Scenario("Answer the optional ratings interactively", ({ Given, When, Then, And }) => {
    const rateComplexity = (prompt: string): string => (/^complexity\b/i.test(prompt) ? "5" : "");
    Given("an empty workspace for a new project", emptyWorkspace);
    When('I start creating "interactive-ratings" without a preset', async () => {
      ({ result, project } = await converse(workspace, "interactive-ratings", () => ""));
      created();
    });
    Then("the command offers the rating questions and lets me skip all of them", async () => {
      const prompts = promptsIn(result.stdout).join("\n");
      expect(prompts).toMatch(/danger[^\n]*skip/i);
      expect(prompts).toMatch(/complexity[^\n]*skip/i);
      expect(prompts).toMatch(/vagueness[^\n]*skip/i);
      expect(prompts).toMatch(/exposure[^\n]*skip/i);
      expect(await readManifest(project)).not.toHaveProperty("ratings");
    });
    When("I rate complexity 5 and skip the other ratings", async () => {
      ({ result, project } = await converse(workspace, "interactive-ratings", rateComplexity));
      created();
    });
    Then('"property-testing" is offered as selected, with its reason', async () => {
      expect(result.stdout).toMatch(/Include Property-based testing\?[^\n]*\[Y\/n\]/);
      expect(result.stdout).toContain("complexity 5");
      expect((await readManifest(project)).features).toContain("property-testing");
    });
    And("I can turn it off before the project is generated", async () => {
      ({ result, project } = await converse(workspace, "interactive-ratings", (prompt) =>
        prompt.includes("Property-based testing") ? "n" : rateComplexity(prompt),
      ));
      created();
      expect((await readManifest(project)).features).not.toContain("property-testing");
    });
  });

  Scenario("Skip every rating", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When('I start creating "unrated-project" without a preset and skip the ratings', async () => {
      ({ result, project } = await converse(workspace, "unrated-project", () => ""));
      created();
    });
    Then("the feature chooser starts with nothing selected", () => {
      expect(result.stdout).toMatch(/danger[^\n]*skip/i);
      expect(result.stdout).not.toContain("[Y/n]");
    });
    And("the project manifest contains no ratings", async () => {
      expect(await readManifest(project)).not.toHaveProperty("ratings");
    });
  });

  ScenarioOutline(
    "Reject an invalid rating before writing files",
    ({ Given, When, Then, And }, example) => {
      Given("an empty workspace for a new project", emptyWorkspace);
      When(
        'I create "invalid-rating" non-interactively with "<rating>" set to "<value>"',
        async () => {
          await create("invalid-rating", `--${example.rating}=${example.value}`);
        },
      );
      Then('the command fails and names "<rating>" and its allowed values', () => {
        expect(result.code).not.toBe(0);
        expect(result.stderr).toContain(example.rating);
        expect(result.stderr).toMatch(/none, low, medium, high, max/);
        expect(result.stderr).toMatch(/0 to 10/);
      });
      And("no project files are written", emptyWorkspace);
    },
  );

  Scenario("Reject combining a preset with ratings", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", emptyWorkspace);
    When(
      'I create "mixed-project" non-interactively with the Minimum preset and danger 8',
      async () => {
        await create("mixed-project", "--preset", "minimum", "--danger", "8");
      },
    );
    Then("the command fails because presets and ratings cannot be combined", () => {
      expect(result.code).not.toBe(0);
      expect(result.stderr).toMatch(/preset.*rating.*cannot be combined/i);
    });
    And("no project files are written", emptyWorkspace);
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
        const actual = Object.fromEntries(paths.map((path, index) => [path, contents[index]]));
        const normalizedManifest = actual[".agent-stack/manifest.json"]?.replace(
          /"at": "[^"]+"/g,
          '"at": "<timestamp>"',
        );
        const expectedFiles = {
          ...minimumPresetFiles,
          ".agent-stack/manifest.json": minimumPresetFiles[".agent-stack/manifest.json"].replace(
            /"at": "[^"]+"/g,
            '"at": "<timestamp>"',
          ),
        };
        expect({ ...actual, ".agent-stack/manifest.json": normalizedManifest }).toEqual(
          expectedFiles,
        );
        const written = await readdir(project, { recursive: true, withFileTypes: true });
        expect(written.filter((entry) => entry.isFile())).toHaveLength(paths.length);
      },
    );
  });
});
