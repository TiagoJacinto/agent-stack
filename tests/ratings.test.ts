import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createFeatureSelection, type OptionalFeatureId } from "../src/catalog.js";
import { generateProject, mergeProject } from "../src/generator.js";
import { projectFiles } from "../src/project-template.js";
import {
  checkDeclined,
  parseDeclined,
  parseRating,
  ratingNames,
  ratingRecord,
  ratingReport,
  suggestions,
  type RatingName,
  type Ratings,
  type SuggestionId,
} from "../src/ratings.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agent-stack-rating-units-"));
  temporaryDirectories.push(directory);
  return directory;
}

const expected: Readonly<
  Record<RatingName, { medium: readonly string[]; high: readonly string[] }>
> = {
  danger: {
    medium: ["strict-types", "strict-lint", "typed-errors"],
    high: ["mutation-testing", "independent review"],
  },
  complexity: { medium: ["property-testing"], high: ["state-machine-testing"] },
  vagueness: { medium: ["example scenarios"], high: ["human checkpoint"] },
  exposure: { medium: ["gitleaks", "dependency-audit"], high: ["hostile-input tests"] },
};

describe("rating policy", () => {
  it.each(ratingNames)("applies the %s cut-offs", (rating) => {
    const ids = (value: number) => suggestions({ [rating]: value }).map(({ id }) => id);
    const { medium, high } = expected[rating];

    expect(ids(3.74)).toEqual([]);
    expect(ids(3.75)).toEqual(medium);
    expect(ids(6.24)).toEqual(medium);
    expect(ids(6.25)).toEqual([...medium, ...high]);
  });

  it("accepts words and numbers, and names the option otherwise", () => {
    expect(parseRating("high", "--danger")).toBe(7.5);
    expect(parseRating("0", "--danger")).toBe(0);
    for (const input of ["11", "-1", "unknown", "", " "]) {
      expect(() => parseRating(input, "--danger")).toThrow(
        /--danger.*none, low, medium, high, max.*0 to 10/,
      );
    }
  });

  it("accepts instruction names with spaces or hyphens", () => {
    expect(
      parseDeclined("independent-review,hostile input tests,hostile-input-tests,gitleaks"),
    ).toEqual(["independent review", "hostile-input tests", "gitleaks"]);
    expect(() => parseDeclined("nonsense")).toThrow(/Unknown item "nonsense"/);
    expect(() => parseDeclined("gitleaks,")).toThrow(/Unknown item/);
  });

  it("rejects declining what no rating suggests or what --features selects", () => {
    expect(() => checkDeclined(["mutation-testing"], { danger: 5 }, [])).toThrow(
      /no given rating suggests/,
    );
    expect(() => checkDeclined(["strict-types"], { danger: 5 }, ["strict-types"])).toThrow(
      /both --features and --without/,
    );
    expect(() => checkDeclined(["gitleaks"], {}, [], ["exposure"])).not.toThrow();
  });

  it("says when a declined feature is still pulled in as a dependency", () => {
    // No suggestion is another feature's dependency today, so the selection is stated directly.
    const declined = new Set<SuggestionId>(["strict-lint"]);
    const record = ratingRecord({ danger: 5 }, ["strict-types", "strict-lint"], declined)!;

    expect(record.suggestions).toContainEqual({
      id: "strict-lint",
      rating: "danger",
      value: 5,
      accepted: true,
    });
    expect(ratingReport(record, record, ["strict-lint"], declined)).toContain(
      "- strict-lint: declined, but still included as a dependency (danger 5)",
    );
  });
});

function ratedSelection(
  ratings: Ratings,
  features: readonly OptionalFeatureId[],
  declined: readonly SuggestionId[] = [],
) {
  const selection = createFeatureSelection(features);
  return {
    ...selection,
    rating: ratingRecord(ratings, selection.features, new Set(declined)),
  };
}

async function snapshot(project: string): Promise<Record<string, string>> {
  const paths = [".agent-stack/manifest.json", "README.md", "AGENTS.md"];
  const contents = await Promise.all(paths.map((path) => readFile(join(project, path), "utf8")));
  return Object.fromEntries(paths.map((path, index) => [path, contents[index]!]));
}

describe("merging ratings", () => {
  const first = ratedSelection({ danger: 8 }, [
    "strict-types",
    "strict-lint",
    "typed-errors",
    "mutation-testing",
    "agent-context",
  ]);

  it("replaces a new rating's value and suggestions, keeps the others, and repeats cleanly", async () => {
    const project = join(await temporaryDirectory(), "merged");
    await generateProject({ targetDirectory: project, selection: first });
    const exposure = ratedSelection({ exposure: 5 }, ["gitleaks", "dependency-audit"]);
    await mergeProject({ targetDirectory: project, selection: exposure });
    const lower = ratedSelection({ danger: 2 }, []);
    await mergeProject({ targetDirectory: project, selection: lower });

    const merged = await snapshot(project);
    const manifest = JSON.parse(merged[".agent-stack/manifest.json"]!);
    expect(manifest.ratings).toEqual({ danger: 2, exposure: 5 });
    expect(manifest.suggestions).toEqual([
      { id: "gitleaks", rating: "exposure", value: 5, accepted: true },
      { id: "dependency-audit", rating: "exposure", value: 5, accepted: true },
    ]);
    expect(merged["README.md"]).toContain("- danger 2\n- exposure 5");
    // Lowering danger takes back its instruction, although AGENTS.md was not regenerated.
    expect(merged["AGENTS.md"]).not.toContain("independent review");
    expect(merged["AGENTS.md"]).not.toContain("Instructions from project ratings");
    expect(merged["README.md"]).not.toContain("independent review");

    const repeated = await mergeProject({ targetDirectory: project, selection: lower });
    expect(repeated.files).toEqual([]);
    expect(await snapshot(project)).toEqual(merged);
  });

  it("keeps another rating's instruction when AGENTS.md is regenerated", async () => {
    // Merging into an empty directory writes a managed block, which a later merge replaces.
    const project = await temporaryDirectory();
    await mergeProject({ targetDirectory: project, selection: first });
    const vagueness = ratedSelection({ vagueness: 5 }, ["agent-context"]);
    await mergeProject({ targetDirectory: project, selection: vagueness });

    const merged = await snapshot(project);
    const manifest = JSON.parse(merged[".agent-stack/manifest.json"]!);
    expect(merged["AGENTS.md"]).toContain("**independent review**");
    expect(merged["AGENTS.md"]).toContain("**example scenarios**");
    expect(merged["README.md"]).toContain("- independent review: added (danger 8)");
    expect(manifest.suggestions).toContainEqual({
      id: "independent review",
      rating: "danger",
      value: 8,
      accepted: true,
    });
    await mergeProject({ targetDirectory: project, selection: vagueness });
    expect(await snapshot(project)).toEqual(merged);
  });

  it("keeps an instruction accepted while a generated AGENTS.md still holds it", async () => {
    const project = join(await temporaryDirectory(), "appended");
    await generateProject({ targetDirectory: project, selection: first });
    const vagueness = ratedSelection({ vagueness: 5 }, ["agent-context"]);
    const result = await mergeProject({ targetDirectory: project, selection: vagueness });

    expect((await snapshot(project))["AGENTS.md"]).toContain("**independent review**");
    expect(result.rating?.suggestions.map(({ accepted }) => accepted)).not.toContain(false);
  });

  it("records a declined feature that the project already has as accepted", async () => {
    const project = join(await temporaryDirectory(), "kept");
    await generateProject({ targetDirectory: project, selection: first });
    const declining = ratedSelection({ danger: 8 }, ["agent-context"], ["mutation-testing"]);
    const result = await mergeProject({ targetDirectory: project, selection: declining });

    expect(result.rating?.suggestions).toContainEqual({
      id: "mutation-testing",
      rating: "danger",
      value: 8,
      accepted: true,
    });
  });
});

describe("without ratings", () => {
  it("leaves every generated file byte-identical", () => {
    const selection = createFeatureSelection(["agent-context", "vitest"]);
    const rated = { ...selection, rating: ratingRecord({}, selection.features, new Set()) };
    const files = projectFiles("plain", rated, { examples: true });

    expect(files).toEqual(projectFiles("plain", selection, { examples: true }));
    expect(files["README.md"]).toMatch(/`\.agent-stack\/manifest\.json`\.\n$/);
    expect(files["AGENTS.md"]).toMatch(
      /Never weaken or remove a failing check merely to make it pass\.\n$/,
    );
    expect(Object.keys(JSON.parse(files[".agent-stack/manifest.json"]!))).toEqual([
      "schemaVersion",
      "packageManager",
      "selection",
      "features",
    ]);
  });
});

function runCli(args: readonly string[], cwd: string, input = "") {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(process.execPath, [resolve("dist/cli.js"), ...args], {
      cwd,
      timeout: 10_000,
    });
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk: Buffer) => (output.stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output.stderr += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => done({ code, ...output }));
    child.stdin.end(input);
  });
}

describe("rating options", () => {
  const rejected: readonly (readonly [string, RegExp])[] = [
    ["--danger 11", /--danger.*0 to 10/],
    ["--danger -1", /--danger.*0 to 10/],
    ["--complexity=huge", /--complexity.*0 to 10/],
    ["--vagueness=", /--vagueness.*0 to 10/],
    ["--exposure 10.1", /--exposure.*0 to 10/],
    ["--preset minimum --danger 8", /preset.*rating.*cannot be combined/],
    ["--preset minimum --without gitleaks", /preset.*rating.*cannot be combined/],
    ["--danger 8 --without nonsense", /Unknown item/],
    ["--danger 8 --without property-testing", /no given rating suggests/],
    ["--without gitleaks", /no given rating suggests/],
    ["--danger 8 --features strict-types --without strict-types", /both --features and --without/],
  ];

  describe.each([
    ["non-interactive", ["--no-interactive"]],
    ["interactive", []],
  ])("%s", (_mode, flags) => {
    it.each(rejected)("rejects %s before writing", async (options, message) => {
      const workspace = await temporaryDirectory();
      // Interactively, unrated ratings may still justify --without, so give them all.
      const skipped = "\n".repeat(30);
      const result = await runCli(
        ["--name", "rejected", ...options.split(" "), ...flags],
        workspace,
        skipped,
      );

      expect(result.code).not.toBe(0);
      expect(result.stderr).toMatch(message);
      expect(await readdir(workspace)).toEqual([]);
    });
  });

  it("requires a preset, features or a rating without prompts", async () => {
    const result = await runCli(
      ["--name", "empty", "--no-interactive"],
      await temporaryDirectory(),
    );

    expect(result.stderr).toMatch(/preset or explicit feature selection is required/);
  });

  it("asks again after an invalid answer, and asks about each suggestion", async () => {
    const workspace = await temporaryDirectory();
    // Package manager, then danger (once invalid), and three skipped ratings.
    const ratings = ["1", "lots", "8", "skip", "n", "no"];
    // Every feature prompt is answered by blank, and each instruction is declined.
    const result = await runCli(
      ["--name", "asked", "--without", "typed-errors"],
      workspace,
      `${ratings.join("\n")}\n${"\n".repeat(15)}n\n`,
    );

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('unknown danger "lots"');
    expect(result.stdout).not.toContain("Include Typed errors?");
    expect(result.stdout).toContain("Include Strict types? (suggested by danger 8) [Y/n]: ");
    expect(result.stdout).toContain("Include independent review? (suggested by danger 8) [Y/n]: ");
    expect(result.stdout).toContain(
      "- independent review: declined (danger 8), an agent instruction that no check enforces",
    );
    expect(result.stdout).not.toMatch(/\bscore\b/i);
  });
});

const manifestPath = ".agent-stack/manifest.json";

async function cli(project: string, ...args: readonly string[]) {
  const result = await runCli(["merge", project, "--no-interactive", ...args], project);
  expect(result.code, result.stderr).toBe(0);
  return result;
}

const read = (project: string, path: string) => readFile(join(project, path), "utf8");

const toCrlf = (content: string) => content.replace(/\r?\n/g, "\r\n");

const occurrences = (content: string, part: string): number => content.split(part).length - 1;

async function created(...args: readonly string[]): Promise<string> {
  const workspace = await temporaryDirectory();
  const result = await runCli(["--name", "made", "--no-interactive", ...args], workspace);
  expect(result.code, result.stderr).toBe(0);
  return join(workspace, "made");
}

describe("the manifest decides what a merge writes", () => {
  it.each([
    ["--features", "vitest"],
    ["--exposure", "5"],
    ["--preset", "minimum"],
  ])(
    "leaves a symlinked AGENTS.md alone for %s %s, unless agent-context is selected",
    async (flag, value) => {
      const project = await temporaryDirectory();
      await writeFile(join(project, "CLAUDE.md"), "# rules\n");
      await symlink("CLAUDE.md", join(project, "AGENTS.md"));
      const result = await runCli(["merge", project, "--no-interactive", flag, value], project);

      if (flag === "--preset") {
        expect(result.stderr).toMatch(/symlink: AGENTS\.md/);
      } else {
        expect(result.code, result.stderr).toBe(0);
      }
      expect(await read(project, "CLAUDE.md")).toBe("# rules\n");
    },
  );

  it("leaves a directory AGENTS.md alone", async () => {
    const project = await temporaryDirectory();
    await mkdir(join(project, "AGENTS.md"));
    await cli(project, "--exposure", "5");
  });

  it.each([
    [["--danger", "8"], ["--vagueness", "5"], "independent review"],
    [["--exposure", "8"], ["--features", "agent-context"], "hostile-input tests"],
    [["--exposure", "8"], ["--preset", "minimum"], "hostile-input tests"],
  ])("keeps the instruction of %j after %j", async (first, second, instruction) => {
    const project = await temporaryDirectory();
    await cli(project, ...first);
    await cli(project, ...second);

    expect(await read(project, "AGENTS.md")).toContain(`**${instruction}**`);
    expect(await read(project, "README.md")).toContain(`- ${instruction}: added`);
    expect(JSON.parse(await read(project, manifestPath)).suggestions).toContainEqual(
      expect.objectContaining({ id: instruction, accepted: true }),
    );
  });

  it("records this run's answer when there is no manifest", async () => {
    const project = await temporaryDirectory();
    await cli(project, "--danger", "8");
    await rm(join(project, manifestPath));
    const declining = ["--danger", "8", "--without", "independent-review"];
    await cli(project, ...declining);

    expect(await read(project, "README.md")).toContain("- independent review: declined");
  });

  it.each([["merged"], ["created"]])(
    "takes a lowered rating's instruction out of a %s project",
    async (kind) => {
      const project =
        kind === "created" ? await created("--danger", "8") : await temporaryDirectory();
      if (kind === "merged") await cli(project, "--danger", "8");
      await cli(project, "--danger", "2");

      for (const path of ["AGENTS.md", "README.md"]) {
        expect(await read(project, path)).not.toContain("independent review");
      }
      expect(await read(project, "AGENTS.md")).toContain("Never weaken or remove a failing check");
    },
  );

  it("replaces the old sections of a created project once each", async () => {
    const project = await created("--danger", "8");
    await cli(project, "--vagueness", "5");

    const agents = await read(project, "AGENTS.md");
    const readme = await read(project, "README.md");
    expect(occurrences(agents, "## Instructions from project ratings")).toBe(1);
    expect(occurrences(agents, "**independent review**")).toBe(1);
    expect(occurrences(readme, "## Project ratings")).toBe(1);
  });

  it("replaces only the section when agent-context is not selected", async () => {
    const project = await temporaryDirectory();
    await cli(project, "--danger", "8", "--features", "agent-context");
    await cli(project, "--exposure", "8");
    const before = await read(project, "AGENTS.md");
    await cli(project, "--danger", "2", "--package-manager", "bun");
    await cli(project, "--exposure", "2", "--package-manager", "bun");

    const after = await read(project, "AGENTS.md");
    expect(after).toBe(
      before.replace(/\n## Instructions from project ratings[\s\S]*?(?=<!--)/, ""),
    );
  });

  it("keeps an old section the user edited", async () => {
    const project = await created("--danger", "8");
    const edited = `${await read(project, "AGENTS.md")}- Also ask Sam.\n`;
    await writeFile(join(project, "AGENTS.md"), edited);
    await cli(project, "--danger", "2");

    expect(await read(project, "AGENTS.md")).toBe(edited);
  });
});

describe("a heading added directly under a rating section", () => {
  it.each([
    ["LF", "2", (text: string) => text],
    ["LF", "9", (text: string) => text],
    ["CRLF", "2", toCrlf],
    ["CRLF", "9", toCrlf],
  ])("survives in a %s file when danger becomes %s", async (_ending, danger, convert) => {
    const project = await created("--danger", "8");
    for (const path of ["AGENTS.md", "README.md"]) {
      const appended = convert(`${await read(project, path)}## Mine\n\nMy text.\n`);
      await writeFile(join(project, path), appended);
    }
    await cli(project, "--danger", danger);

    const agents = await read(project, "AGENTS.md");
    const readme = await read(project, "README.md");
    // At 9 the instruction stays, and issue 35 repeats all of AGENTS.md, with or without a rating.
    if (danger === "2") expect(agents).not.toContain("**independent review**");
    expect(occurrences(readme, "## Project ratings")).toBe(1);
    expect(readme).toContain(`- danger ${danger}`);
    for (const content of [agents, readme]) {
      expect(content).toContain(convert("\n## Mine\n\nMy text.\n"));
    }
    const merged = await snapshot(project);
    await cli(project, "--danger", danger);
    expect(await snapshot(project)).toEqual(merged);
  });

  it("does not count a line that only starts with a hash", async () => {
    const project = await created("--danger", "8");
    const edited = `${await read(project, "AGENTS.md")}#42 is the example to follow.\n`;
    await writeFile(join(project, "AGENTS.md"), edited);
    await cli(project, "--danger", "2");

    expect(await read(project, "AGENTS.md")).toBe(edited);
  });
});

describe("scripts after merging features that ratings suggest", () => {
  const scriptsOf = async (project: string): Promise<Record<string, string>> =>
    JSON.parse(await read(project, "package.json")).scripts;
  const notChecked = (stdout: string): readonly string[] =>
    stdout.split("\n").filter((line) => line.startsWith("Not checked yet: "));

  it.each([
    ["pnpm", "pnpm"],
    ["bun", "bun run"],
  ])("runs them from the generated scripts and workflow with %s", async (manager, run) => {
    const project = await created(
      "--features",
      "oxfmt,github-actions",
      "--package-manager",
      manager,
    );
    const merge = ["--danger", "8", "--package-manager", manager];
    const { stdout } = await cli(project, ...merge);

    expect(await scriptsOf(project)).toMatchObject({
      check: ["format:check", "lint", "typecheck", "test"]
        .map((name) => `${run} ${name}`)
        .join(" && "),
      lint: "oxlint .",
      test: "vitest run --passWithNoTests",
      mutation: "stryker run",
    });
    expect(await read(project, ".github/workflows/ci.yml")).toContain(`- run: ${run} mutation\n`);
    expect(notChecked(stdout)).toEqual([]);
    expect((await cli(project, ...merge)).stdout).toContain("(0 files)");
  });

  it("names each one that the user's own scripts leave out, every time", async () => {
    const project = await temporaryDirectory();
    const own = { check: "pnpm typecheck", typecheck: "tsc --noEmit", mutation: "echo later" };
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "own", scripts: own }));
    const first = await cli(project, "--danger", "8");

    expect(await scriptsOf(project)).toMatchObject(own);
    expect(notChecked(first.stdout)).toEqual(
      [
        ["check", "Oxlint", "pnpm lint"],
        ["check", "Vitest", "pnpm test"],
        ["mutation", "Stryker", "stryker run"],
      ].map(
        ([script, tool, command]) =>
          `Not checked yet: package.json: the kept script "${script}" does not run ${tool}. Add "${command}" to it.`,
      ),
    );
    const repeated = await cli(project, "--danger", "8");
    expect(notChecked(repeated.stdout)).toEqual(notChecked(first.stdout));
    expect(repeated.stdout).toContain("(0 files)");
  });

  it("neither adds nor names a declined one", async () => {
    const project = await created("--features", "oxfmt");
    const { stdout } = await cli(project, "--danger", "8", "--without", "mutation-testing");

    expect(await scriptsOf(project)).not.toHaveProperty("mutation");
    expect(notChecked(stdout)).toEqual([]);
  });

  it("records a check removed by hand and then declined as declined", async () => {
    const project = await created("--danger", "8");
    const manifest = JSON.parse(await read(project, "package.json"));
    delete manifest.scripts.mutation;
    delete manifest.devDependencies["@stryker-mutator/core"];
    delete manifest.devDependencies["@stryker-mutator/vitest-runner"];
    await writeFile(join(project, "package.json"), JSON.stringify(manifest));

    const { stdout } = await cli(project, "--danger", "8", "--without", "mutation-testing");

    expect(stdout).toContain("- mutation-testing: declined (danger 8)\n");
    expect(await read(project, "README.md")).toContain("- mutation-testing: declined (danger 8)");
    const recorded = JSON.parse(await read(project, ".agent-stack/manifest.json"));
    expect(recorded.suggestions).toContainEqual(
      expect.objectContaining({ id: "mutation-testing", accepted: false }),
    );
  });
});

describe("the record after a check is removed by hand", () => {
  interface Package {
    readonly scripts: Record<string, string>;
    readonly devDependencies: Record<string, string>;
  }
  const edited = async (
    ratings: readonly string[],
    {
      dependencies = [],
      scripts = {},
    }: {
      readonly dependencies?: readonly string[];
      /** An undefined script is deleted. */
      readonly scripts?: Readonly<Record<string, string | undefined>>;
    },
  ): Promise<string> => {
    const project = await created(...ratings);
    const contents: Package = JSON.parse(await read(project, "package.json"));
    const devDependencies = Object.fromEntries(
      Object.entries(contents.devDependencies).filter(([name]) => !dependencies.includes(name)),
    );
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({
        ...contents,
        scripts: { ...contents.scripts, ...scripts },
        devDependencies,
      }),
    );
    return project;
  };
  const acceptedIn = async (project: string): Promise<Readonly<Record<string, boolean>>> => {
    const { suggestions: recorded } = JSON.parse(await read(project, manifestPath)) as {
      suggestions: readonly { id: string; accepted: boolean }[];
    };
    const readme = await read(project, "README.md");
    recorded.forEach(({ id, accepted }) =>
      expect(readme).toContain(`- ${id}: ${accepted ? "added" : "declined"} (`),
    );
    return Object.fromEntries(recorded.map(({ id, accepted }) => [id, accepted]));
  };
  const danger5 = ["--danger", "5"];
  const danger8 = ["--danger", "8"];
  const complexity5 = ["--complexity", "5"];
  const complexity8 = ["--complexity", "8"];
  const fastCheck = ["fast-check", "@fast-check/vitest"];
  const withoutOxlint = {
    dependencies: ["oxlint"],
    scripts: { lint: undefined, check: "pnpm typecheck" },
  };
  const withoutVitest = {
    dependencies: ["vitest"],
    scripts: { test: undefined, check: "pnpm typecheck" },
  };

  it.each([
    ["Oxlint", danger5, withoutOxlint, ["strict-lint"]],
    ["Vitest", complexity8, withoutVitest, ["property-testing", "state-machine-testing"]],
    ["oxlint-tsgolint", danger5, { dependencies: ["oxlint-tsgolint"] }, ["strict-lint"]],
    ["@fast-check/vitest", complexity5, { dependencies: fastCheck }, ["property-testing"]],
    [
      "fast-check and @fast-check/vitest",
      complexity8,
      { dependencies: fastCheck },
      ["property-testing", "state-machine-testing"],
    ],
  ])("says that %s took its checks along", async (_name, ratings, edit, gone) => {
    const expectGone = async (project: string): Promise<void> => {
      const accepted = await acceptedIn(project);
      expect(gone.map((id) => accepted[id])).toEqual(gone.map(() => false));
    };
    const declining = [...ratings, "--without", gone.join(",")];
    const declined = await edited(ratings, edit);
    const { stdout } = await cli(declined, ...declining);
    gone.forEach((id) => expect(stdout).toContain(`- ${id}: declined (`));
    await expectGone(declined);
    expect((await cli(declined, ...declining)).stdout).toContain("(0 files)");

    const unrelated = await edited(ratings, edit);
    await cli(unrelated, "--vagueness", "5");
    await expectGone(unrelated);
  });

  it("says that Vitest took mutation testing along, although Stryker stays", async () => {
    const project = await edited(danger8, withoutVitest);
    await cli(project, "--vagueness", "5");

    expect(await acceptedIn(project)).toMatchObject({
      "strict-lint": true,
      "mutation-testing": false,
    });
  });

  it.each([
    ["fast-check", { "property-testing": true, "state-machine-testing": false }],
    ["@fast-check/vitest", { "property-testing": false, "state-machine-testing": true }],
  ])("tells the two fast-check features apart when only %s is gone", async (name, expected) => {
    const project = await edited(complexity8, { dependencies: [name] });
    await cli(project, "--vagueness", "5");

    expect(await acceptedIn(project)).toMatchObject(expected);
  });

  it("keeps state-machine testing declined when property testing brings fast-check back", async () => {
    const project = await edited(complexity8, { dependencies: fastCheck });
    const declining = [...complexity8, "--without", "state-machine-testing"];
    const first = await cli(project, ...declining);
    const expected = { "property-testing": true, "state-machine-testing": false };

    expect(first.stdout).toContain("- state-machine-testing: declined (complexity 8)\n");
    expect(await acceptedIn(project)).toMatchObject(expected);
    expect((await cli(project, ...declining)).stdout).toContain("(0 files)");
    await cli(project, "--vagueness", "5");
    expect(await acceptedIn(project)).toMatchObject(expected);
  });

  it("says that the checks are back once Vitest is", async () => {
    const project = await edited(complexity8, withoutVitest);
    await cli(project, "--vagueness", "5");
    await cli(project, "--features", "vitest");

    expect(await acceptedIn(project)).toMatchObject({
      "property-testing": true,
      "state-machine-testing": true,
    });
  });

  it.each([
    ["pnpm dlx stryker run", true],
    ["stryker run --concurrency 2", true],
    ["npx stryker@10 run | tee mutation.log", true],
    ["pnpm run mutate", true],
    ["echo stryker is gone", false],
    ["node scripts/mutate.js", false],
  ])("after a merge, a kept mutation script %j without Stryker gives %s", async (script, stays) => {
    const project = await edited(danger8, {
      dependencies: ["@stryker-mutator/core", "@stryker-mutator/vitest-runner"],
      scripts: { mutation: script, mutate: "stryker run" },
    });
    await cli(project, "--vagueness", "5");

    expect(await acceptedIn(project)).toMatchObject({ "mutation-testing": stays });
  });

  it.each([
    ["strict-lint", danger5, { dependencies: ["oxlint"], scripts: { lint: "pnpm dlx oxlint ." } }],
    [
      "property-testing",
      complexity5,
      { dependencies: ["vitest"], scripts: { test: "npx vitest" } },
    ],
  ])("keeps %s when the user's own script starts its tool", async (id, ratings, edit) => {
    const project = await edited(ratings, edit);
    await cli(project, "--vagueness", "5");

    expect(await acceptedIn(project)).toMatchObject({ [id]: true });
  });
});

describe("a preset merge after declining a check", () => {
  it.each([
    ["minimum", "exposure", "5", "gitleaks"],
    ["low", "exposure", "5", "gitleaks"],
    ["medium", "exposure", "5", "gitleaks"],
    ["high", "exposure", "5", "gitleaks"],
    ["maximum", "exposure", "5", "gitleaks"],
    ["maximum", "danger", "8", "mutation-testing"],
    ["maximum", "complexity", "5", "property-testing"],
  ])("%s records what the project now has, for %s %s without %s", async (preset, ...declined) => {
    const [rating, value, check] = declined;
    const project = await temporaryDirectory();
    await cli(project, `--${rating}`, value, "--without", check);
    await cli(project, "--preset", preset);

    const manifest = JSON.parse(await read(project, manifestPath));
    const accepted = manifest.features.includes(check);
    expect(manifest.ratings).toEqual({ [rating]: Number(value) });
    expect(manifest.suggestions).toContainEqual({
      id: check,
      rating,
      value: Number(value),
      accepted,
    });
    expect(await read(project, "README.md")).toContain(
      `- ${check}: ${accepted ? "added" : "declined"} (${rating} ${value})`,
    );
    const merged = await snapshot(project);
    await cli(project, "--preset", preset);
    expect(await snapshot(project)).toEqual(merged);
  });
});

describe("line endings of the files that hold rating sections", () => {
  const toLf = (content: string) => content.replaceAll("\r\n", "\n");
  const endings: Readonly<Record<string, (content: string) => string>> = {
    LF: (content) => content,
    CRLF: toCrlf,
    mixed: (content) =>
      content
        .split("\n")
        .map((line, index, { length }) =>
          index === length - 1 ? line : `${line}${index % 2 === 0 ? "\r\n" : "\n"}`,
        )
        .join(""),
    "LF without a final newline": (content) => content.replace(/\n$/, ""),
    "CRLF without a final newline": (content) => toCrlf(content).replace(/\r\n$/, ""),
  };
  const changes = {
    lowering: { from: { danger: 8 }, to: { danger: 2 }, features: [], instructions: [] },
    raising: {
      from: { vagueness: 5 },
      to: { vagueness: 8 },
      features: ["agent-context"],
      instructions: ["example scenarios", "human checkpoint"],
    },
    "raising without new instructions": {
      from: { danger: 8 },
      to: { danger: 9 },
      features: ["agent-context"],
      instructions: ["independent review"],
    },
    adding: {
      from: { danger: 8 },
      to: { vagueness: 5 },
      features: ["agent-context"],
      instructions: ["independent review", "example scenarios"],
    },
  } as const;
  const cases = ["create", "merge"].flatMap((command) =>
    Object.keys(endings).flatMap((ending) =>
      (["lowering", "raising", "raising without new instructions", "adding"] as const).map(
        (change) => [change, command, ending] as const,
      ),
    ),
  );

  it.each(cases)("%s a rating after %s, with %s", async (change, command, ending) => {
    const { from, to, features, instructions } = changes[change];
    const project = await temporaryDirectory();
    const start = command === "create" ? generateProject : mergeProject;
    await start({ targetDirectory: project, selection: ratedSelection(from, ["agent-context"]) });
    const paths = ["README.md", "AGENTS.md"] as const;
    await Promise.all(
      paths.map(async (path) =>
        writeFile(join(project, path), endings[ending]!(await read(project, path))),
      ),
    );
    const before = await snapshot(project);
    const selection = ratedSelection(to, features);
    await mergeProject({ targetDirectory: project, selection });
    const after = await snapshot(project);

    const agents = after["AGENTS.md"]!;
    const readme = after["README.md"]!;
    expect(occurrences(readme, "## Project ratings")).toBe(1);
    expect(occurrences(agents, "## Instructions from project ratings")).toBe(
      instructions.length > 0 ? 1 : 0,
    );
    expect(toLf(agents).match(/(?<=\n\*\*)[^*]+(?=\*\*: )/g) ?? []).toEqual(instructions);
    const given = Object.entries({ ...(change === "adding" ? from : {}), ...to });
    expect(toLf(readme)).toContain(
      `## Project ratings\n\n${given.map(([name, value]) => `- ${name} ${value}`).join("\n")}\n\n`,
    );
    if (ending.startsWith("LF")) expect(agents + readme).not.toContain("\r");
    if (ending.startsWith("CRLF")) expect(agents + readme).not.toMatch(/(?<!\r)\n/);
    // In a created project the section comes last, so removing it leaves the start as it was.
    if (command === "create" && change === "lowering") {
      expect(before["AGENTS.md"]!.startsWith(agents)).toBe(true);
      expect(agents.endsWith("\n")).toBe(!ending.includes("without"));
    }

    const repeated = await mergeProject({ targetDirectory: project, selection });
    expect(repeated.files).toEqual([]);
    expect(await snapshot(project)).toEqual(after);
  });

  it("leaves an edited CRLF section as it is", async () => {
    const project = await created("--danger", "8");
    const edited = toCrlf(`${await read(project, "AGENTS.md")}- Also ask Sam.\n`);
    await writeFile(join(project, "AGENTS.md"), edited);
    await cli(project, "--danger", "2");

    expect(await read(project, "AGENTS.md")).toBe(edited);
  });
});

describe("repeated --without", () => {
  it("adds up", async () => {
    const project = await created(
      "--danger",
      "8",
      "--without",
      "strict-types",
      "--without",
      "mutation-testing",
    );
    const { features } = JSON.parse(await read(project, manifestPath));

    expect(features).not.toContain("strict-types");
    expect(features).not.toContain("mutation-testing");
  });
});

describe("hand-edited rating data", () => {
  const suggestion = { id: "gitleaks", rating: "exposure", value: 5, accepted: true };

  it.each([
    [{ ratings: null }, "ratings"],
    [{ ratings: { danger: 99 }, suggestions: { a: 1 } }, "ratings.danger"],
    [{ ratings: { danger: "high" }, suggestions: [null] }, "ratings.danger"],
    [{ ratings: { foo: 3 }, suggestions: [1] }, "ratings.foo"],
    [{ ratings: { danger: null } }, "ratings.danger"],
    [{ suggestions: { a: 1 } }, "suggestions"],
    [{ suggestions: [null] }, "suggestions[0]"],
    [{ suggestions: [{ ...suggestion, id: "nonsense" }] }, "suggestions[0].id"],
    [{ suggestions: [{ ...suggestion, rating: "foo" }] }, "suggestions[0].rating"],
    [{ suggestions: [suggestion, { ...suggestion, value: 11 }] }, "suggestions[1].value"],
    [{ suggestions: [{ ...suggestion, accepted: "yes" }] }, "suggestions[0].accepted"],
    [{ suggestions: [suggestion] }, "suggestions[0].value"],
    [
      { ratings: { exposure: 5 }, suggestions: [suggestion, { ...suggestion, rating: "danger" }] },
      "suggestions[1].value",
    ],
    [{ ratings: { exposure: 8 }, suggestions: [suggestion] }, "suggestions[0].value"],
    [
      { ratings: { exposure: 5 }, suggestions: [{ ...suggestion, id: "strict-types" }] },
      "suggestions[0].id",
    ],
    [{ ratings: { exposure: 2 }, suggestions: [{ ...suggestion, value: 2 }] }, "suggestions[0].id"],
  ])("rejects %j, naming %s, and writes nothing", async (manifest, key) => {
    const project = await temporaryDirectory();
    await mkdir(join(project, ".agent-stack"));
    await writeFile(join(project, manifestPath), JSON.stringify(manifest));
    const result = await runCli(
      ["merge", project, "--no-interactive", "--vagueness", "5"],
      project,
    );

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`.agent-stack/manifest.json: ${key} `);
    expect(await read(project, manifestPath)).toBe(JSON.stringify(manifest));
    expect(await readdir(project)).toEqual([".agent-stack"]);
  });
});

describe("piped input that ends early", () => {
  it.each([["1\n8\n"], ["1\nbogus"], ["1\n\n\n\n"], [""]])(
    "writes nothing after %j",
    async (input) => {
      const workspace = await temporaryDirectory();
      const result = await runCli(["--name", "cut"], workspace, input);

      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(
        /input ended before the project ratings questions were answered/i,
      );
      expect(await readdir(workspace)).toEqual([]);
    },
  );

  it("writes nothing when only the instruction question is unanswered", async () => {
    const ratings = "1\n8\n\n\n\n";
    const full = await runCli(
      ["--name", "full"],
      await temporaryDirectory(),
      `${ratings}${"\n".repeat(40)}`,
    );
    const questions = occurrences(full.stdout, "Include ");
    const workspace = await temporaryDirectory();
    const result = await runCli(
      ["--name", "cut"],
      workspace,
      `${ratings}${"\n".repeat(questions - 1)}`,
    );

    expect(result.code).toBe(1);
    expect(await readdir(workspace)).toEqual([]);
  });

  it("does not merge", async () => {
    const project = await temporaryDirectory();
    const result = await runCli(["merge", project], project, "1\n8\n");

    expect(result.code).toBe(1);
    expect(await readdir(project)).toEqual([]);
  });

  it("takes an explicit blank line as an answer", async () => {
    const result = await runCli(["--name", "blank"], await temporaryDirectory(), "1\n\n\n\n\n");

    expect(result.code, result.stderr).toBe(0);
  });
});
