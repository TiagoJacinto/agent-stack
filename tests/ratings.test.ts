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

  it("removes a declined instruction, without a manifest to say otherwise", async () => {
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
