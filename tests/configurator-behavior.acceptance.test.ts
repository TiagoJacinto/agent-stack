import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vitest";

const feature = await loadFeature("features/configurator-behavior.feature");
const execute = promisify(execFile);
const scenarios = [
  [
    "Stop from the configurator",
    "I press Ctrl+C in the terminal",
    "the configurator exits and restores the terminal",
    [
      "3 ctrl+c 80x24",
      "3 ctrl+c 181x49",
      "3 ctrl+c review 80x24",
      "3 ctrl+c review 181x49",
      "3 ctrl+c progress 80x24",
      "3 ctrl+c progress 181x49",
      "3 ctrl+c failure 80x24",
      "3 ctrl+c failure 181x49",
    ],
  ],
  [
    "See hidden feature rows",
    "I scroll and resize the feature list",
    "hidden rows above and below are announced without blank rows",
    ["4 hidden rows 80x24", "4 hidden rows 181x49"],
  ],
  [
    "Understand rating suggestions",
    "I focus the danger rating",
    "the screen describes its suggestions",
    ["9 high rating help 80x24", "9 high rating help 181x49"],
  ],
  [
    "Return from review",
    "I open review and return to the feature list",
    "my position and choices remain",
    [
      "11 review keeps place 80x24",
      "11 review keeps place 181x49",
      "11 name cursor after review 80x24",
      "11 name cursor after review 181x49",
    ],
  ],
  [
    "Confirm before discarding choices",
    "I change a choice and press Escape",
    "the configurator warns before discarding it",
    ["12 esc keeps changes 80x24", "12 esc keeps changes 181x49"],
  ],
  [
    "Follow installation progress",
    "I create a project from review",
    "the screen identifies the running installation",
    ["13 progress shown"],
  ],
  [
    "Understand a failed project check",
    "the generated project check fails",
    "the failure screen identifies the failed stage and lets me exit",
    ["13 check failure 80x24", "13 check failure 181x49"],
  ],
  [
    "Navigate repeatedly without losing the display",
    "I move repeatedly between the settings and feature list",
    "the screen keeps its rows and exactly one cursor",
    ["1 repeated navigation 80x24", "1 repeated navigation 181x49"],
  ],
  [
    "Paste into the middle of a project name",
    "I paste text at the name cursor and continue typing",
    "the name keeps the pasted and typed text at that position",
    ["1 paste in name 80x24", "1 paste in name 181x49"],
  ],
  [
    "Read a colored tool error",
    "the package manager reports a colored error",
    "the failure screen shows the message without terminal codes",
    ["2 colored failure 80x24", "2 colored failure 181x49"],
  ],
  [
    "Keep the display intact with a long name",
    "I enter a long project name",
    "the settings, feature rows, and borders remain visible",
    ["1 long name layout 80x24", "1 long name layout 181x49"],
  ],
  [
    "Paste a name containing terminal codes",
    "I paste a name containing terminal control codes",
    "the name displays without terminal codes",
    ["2 paste control codes 80x24", "2 paste control codes 181x49"],
  ],
  [
    "Read a failure after resizing",
    "I scroll a long failure and resize the terminal",
    "scrolling and the error lines remain correct",
    [
      "13 resize failure scroll 80x24",
      "13 resize failure scroll 181x49",
      "13 long failure heading 80x24",
      "13 long failure heading 181x49",
    ],
  ],
  [
    "Read wide tool output on the failure screen",
    "the package manager reports wide characters and tabs",
    "the failure screen keeps the output and recovery steps visible",
    [
      "13 one wide failure line 80x24",
      "13 one wide failure line 181x49",
      "13 repeated emoji failure 80x24",
      "13 repeated emoji failure 181x49",
      "13 repeated CJK failure 80x24",
      "13 repeated CJK failure 181x49",
      "13 tabbed failure 80x24",
      "13 tabbed failure 181x49",
    ],
  ],
  [
    "Keep the display intact beside a long directory notice",
    "I open a non-empty target from a long folder path",
    "the notice, settings, feature rows, and cursor remain visible",
    [
      "1 long ASCII folder notice 80x24",
      "1 long ASCII folder notice 181x49",
      "1 long CJK folder notice 80x24",
      "1 long CJK folder notice 181x49",
    ],
  ],
  [
    "Read details beside a capped directory notice",
    "I select a strictness level from a non-empty target with a very long path",
    "the notice, settings, details, feature rows, and cursor remain usable",
    ["1 capped notice details 80x24", "1 capped notice details 181x49"],
  ],
  [
    "Review a wide folder path",
    "I open review for a folder whose path contains wide characters",
    "the complete folder path is visible in review",
    ["14 wide review path 80x24", "14 wide review path 181x49"],
  ],
] as const;

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  let workspace = "";
  let output = "";
  AfterEachScenario(async () => {
    if (workspace) await rm(workspace, { recursive: true, force: true });
  });
  for (const [name, action, result, checks] of scenarios) {
    Scenario(name, ({ Given, When, Then }) => {
      Given("the built configurator is available", async () => {
        workspace = await mkdtemp(join(tmpdir(), "configurator-scenario-"));
      });
      When(action, async () => {
        const results = await Promise.all(
          checks.map((check, index) =>
            execute(
              "python3",
              [
                "-I",
                resolve("docs/agents/verification/screen_check.py"),
                ".",
                join(workspace, `${index}.txt`),
                check,
              ],
              { timeout: 45_000 },
            ),
          ),
        );
        output = results.map((item) => item.stdout).join("\n");
      });
      Then(result, () => {
        expect(output.match(/^PASS /gm)).toHaveLength(checks.length);
      });
    });
  }
});
