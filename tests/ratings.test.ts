import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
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
    // AGENTS.md was not regenerated, so it keeps what the first run wrote.
    expect(merged["AGENTS.md"]).toContain("**independent review**");

    const repeated = await mergeProject({ targetDirectory: project, selection: lower });
    expect(repeated.files).toEqual([]);
    expect(await snapshot(project)).toEqual(merged);
  });

  it("records an instruction as not accepted once AGENTS.md is regenerated without it", async () => {
    // Merging into an empty directory writes a managed block, which a later merge replaces.
    const project = await temporaryDirectory();
    await mergeProject({ targetDirectory: project, selection: first });
    const vagueness = ratedSelection({ vagueness: 5 }, ["agent-context"]);
    await mergeProject({ targetDirectory: project, selection: vagueness });

    const merged = await snapshot(project);
    const manifest = JSON.parse(merged[".agent-stack/manifest.json"]!);
    expect(merged["AGENTS.md"]).not.toContain("independent review");
    expect(merged["AGENTS.md"]).toContain("**example scenarios**");
    expect(manifest.suggestions).toContainEqual({
      id: "independent review",
      rating: "danger",
      value: 8,
      accepted: false,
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
