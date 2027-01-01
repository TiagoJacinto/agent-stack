import { spawn, execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { describeFeature, loadFeature } from "@amiceli/vitest-cucumber";
import { expect } from "vitest";

const feature = await loadFeature("features/combinable-presets.feature");
const executeFile = promisify(execFile);
type Result = { code: number | null; stdout: string; stderr: string };
type Manifest = {
  presets?: string[];
  features: string[];
  selection?: { presets?: string[]; omitted: string[] };
};

async function runCli(args: string[], cwd: string): Promise<Result> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [resolve("dist/cli.js"), ...args], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI did not finish: ${args.join(" ")}\n${stdout}\n${stderr}`));
    }, 180_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolveResult({ code, stdout, stderr });
    });
    child.stdin.end();
  });
}

async function runScreen(
  cwd: string,
  args: readonly string[],
  keys: readonly string[],
): Promise<string> {
  const script = `
import fcntl, os, pty, re, select, signal, struct, termios, time, sys
cwd, cli = sys.argv[1], sys.argv[2]
args = sys.argv[3].split("\\x1f") if sys.argv[3] else []
actions = sys.argv[4:]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.environ["TERM"] = "xterm-256color"
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("bun", ["bun", cli, "create", *args])

def drain(duration):
    data = b""
    end = time.time() + duration
    while time.time() < end:
        if not select.select([fd], [], [], 0.05)[0]:
            continue
        try:
            chunk = os.read(fd, 16384)
        except OSError:
            break
        if not chunk:
            break
        data += chunk
    return data

def render(data, rows=24, cols=80):
    grid = [[" "] * cols for _ in range(rows)]
    row = col = 0
    text = data.decode(errors="replace")
    tokens = re.split(r"(\\x1b\\[[0-9;?<>=]*[A-Za-z]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\))", text)
    for token in tokens:
        match = re.fullmatch(r"\\x1b\\[([0-9;?<>=]*)([A-Za-z])", token)
        if match:
            params, final = match.group(1).lstrip("?<>="), match.group(2)
            numbers = [int(part) if part.isdigit() else 0 for part in params.split(";")] if params else []
            if final == "H":
                row = (numbers[0] if numbers else 1) - 1
                col = (numbers[1] if len(numbers) > 1 else 1) - 1
            elif final == "J":
                grid = [[" "] * cols for _ in range(rows)]
            continue
        if token.startswith("\\x1b"):
            continue
        for char in token:
            if char == "\\r":
                col = 0
            elif char == "\\n":
                row = min(row + 1, rows - 1)
            elif char.isprintable() and 0 <= row < rows and 0 <= col < cols:
                grid[row][col] = char
                col += 1
    return "\\n".join("".join(line).rstrip() for line in grid)

out = b""
deadline = time.time() + 8
while time.time() < deadline and b"Formatting" not in out:
    out += drain(0.2)
for action in actions:
    keys = {"enter": b"\\r", "down": b"\\x1b[B", "right": b"\\x1b[C", "space": b" "}
    os.write(fd, keys[action])
    out += drain(0.4)
os.write(fd, b"\\x03")
out += drain(0.4)
try:
    os.kill(pid, signal.SIGKILL)
except OSError:
    pass
print(render(out))
`;
  const { stdout } = await executeFile(
    "python3",
    ["-c", script, cwd, resolve("dist/cli.js"), args.join("\x1f"), ...keys],
    {
      timeout: 20_000,
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  return stdout;
}

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  let workspace: string;
  let project: string;
  let result: Result;
  let screen = "";

  AfterEachScenario(async () => {
    if (workspace) await rm(workspace, { recursive: true, force: true });
  });

  async function manifest(): Promise<Manifest> {
    return JSON.parse(await readFile(join(project, ".agent-stack/manifest.json"), "utf8"));
  }

  async function checkProject() {
    for (const args of [["install"], ["run", "check"]]) {
      await executeFile("npm", ["exec", "--yes", "pnpm@10.11.0", "--", ...args], {
        cwd: project,
        timeout: 150_000,
        maxBuffer: 10 * 1024 * 1024,
      });
    }
  }

  Scenario("Create a project with an Include preset", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", async () => {
      workspace = await mkdtemp(join(tmpdir(), "agent-stack-include-"));
    });
    When(
      "I create {string} non-interactively with the preset {string}",
      async (_context, name: string, preset: string) => {
        project = join(workspace, name);
        result = await runCli(
          ["create", "--name", name, "--no-interactive", "--preset", preset],
          workspace,
        );
      },
    );
    Then("the generated project includes vite-react", async () => {
      expect(result.code, result.stderr).toBe(0);
      expect((await manifest()).features).toContain("vite-react");
    });
    And(
      "the generated manifest records the presets {string}",
      async (_context, presets: string) => {
        const recorded = (await manifest()).presets ?? (await manifest()).selection?.presets ?? [];
        expect(recorded).toEqual(presets.split(","));
      },
    );
    And("installing dependencies and running the project checks succeeds", async () => {
      await checkProject();
    });
  });

  Scenario("Combine a strictness level with an Include preset", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", async () => {
      workspace = await mkdtemp(join(tmpdir(), "agent-stack-combined-"));
    });
    When(
      "I create {string} non-interactively with the preset {string}",
      async (_context, name: string, preset: string) => {
        project = join(workspace, name);
        result = await runCli(
          ["create", "--name", name, "--no-interactive", "--preset", preset],
          workspace,
        );
      },
    );
    Then("the generated project includes Medium and the control plane", async () => {
      expect(result.code, result.stderr).toBe(0);
      expect((await manifest()).features).toEqual(
        expect.arrayContaining(["strict-lint", "control-plane-template", "control-plane-health"]),
      );
    });
    And(
      "the generated manifest records the presets {string}",
      async (_context, presets: string) => {
        const recorded = (await manifest()).presets ?? [];
        expect(recorded).toEqual(presets.split(","));
      },
    );
    And("the generated shipping gates follow Medium", async () => {
      const gates = JSON.parse(
        await readFile(join(project, ".agent-stack/shipping-gates.json"), "utf8"),
      ) as { gates: string[] };
      expect(gates.gates).toContain("changed-code coverage, SAST, and contract checks");
    });
    And("installing dependencies and running the project checks succeeds", async () => {
      await checkProject();
    });
  });

  Scenario("Remove one page from a combined preset", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", async () => {
      workspace = await mkdtemp(join(tmpdir(), "agent-stack-without-"));
    });
    When(
      "I create {string} non-interactively with the preset {string} without {string}",
      async (_context, name: string, preset: string, omitted: string) => {
        project = join(workspace, name);
        result = await runCli(
          ["create", "--name", name, "--no-interactive", "--preset", preset, "--without", omitted],
          workspace,
        );
      },
    );
    Then("the generated project includes the control plane without Health", async () => {
      expect(result.code, result.stderr).toBe(0);
      expect((await manifest()).features).toContain("control-plane-template");
      expect((await manifest()).features).not.toContain("control-plane-health");
    });
    And(
      "the generated manifest records the presets {string}",
      async (_context, presets: string) => {
        expect((await manifest()).presets ?? []).toEqual(presets.split(","));
      },
    );
    And("the generated manifest records {string} as omitted", async (_context, omitted: string) => {
      expect((await manifest()).selection?.omitted ?? []).toContain(omitted);
    });
    And("installing dependencies and running the project checks succeeds", async () => {
      await checkProject();
    });
  });

  Scenario("Refuse two strictness levels before writing", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", async () => {
      workspace = await mkdtemp(join(tmpdir(), "agent-stack-two-levels-"));
    });
    When(
      "I try to create {string} non-interactively with the preset {string}",
      async (_context, name: string, preset: string) => {
        project = join(workspace, name);
        result = await runCli(
          ["create", "--name", name, "--no-interactive", "--preset", preset],
          workspace,
        );
      },
    );
    Then("the command fails before writing a project", async () => {
      expect(result.code).not.toBe(0);
      await expect(readFile(join(project, "package.json"), "utf8")).rejects.toThrow();
    });
    And("the error names both strictness levels", () => {
      expect(`${result.stdout}${result.stderr}`).toMatch(/low/);
      expect(`${result.stdout}${result.stderr}`).toMatch(/high/);
    });
  });

  Scenario("Refuse an unknown preset before writing", ({ Given, When, Then, And }) => {
    Given("an empty workspace for a new project", async () => {
      workspace = await mkdtemp(join(tmpdir(), "agent-stack-unknown-"));
    });
    When(
      "I try to create {string} non-interactively with the preset {string}",
      async (_context, name: string, preset: string) => {
        project = join(workspace, name);
        result = await runCli(
          ["create", "--name", name, "--no-interactive", "--preset", preset],
          workspace,
        );
      },
    );
    Then("the command fails before writing a project", async () => {
      expect(result.code).not.toBe(0);
      await expect(readFile(join(project, "package.json"), "utf8")).rejects.toThrow();
    });
    And("the error names the unknown preset", () => {
      expect(`${result.stdout}${result.stderr}`).toContain("nonsense");
    });
  });

  Scenario(
    "Keep combined presets when the screen opens with flags",
    ({ Given, When, Then, And }) => {
      Given("an empty workspace for a new project", async () => {
        workspace = await mkdtemp(join(tmpdir(), "agent-stack-screen-flags-"));
      });
      When("I open the interactive configurator with {string}", async (_context, flags: string) => {
        screen = await runScreen(workspace, flags.split(/\s+/), []);
      });
      Then("the screen shows Medium and Control plane", () => {
        expect(screen).toContain("Medium");
        expect(screen).toContain("Control plane");
      });
      And("Enter opens a review that keeps Control plane without Health", async () => {
        screen = await runScreen(
          workspace,
          [
            "--preset",
            "medium,control-plane",
            "--without",
            "control-plane-health",
            "--danger",
            "8",
          ],
          ["enter"],
        );
        expect(screen).toContain("Review");
        expect(screen).toContain("Control plane");
        expect(screen).toContain("without Health");
        expect(screen).not.toContain("Health,");
      });
    },
  );
  Scenario(
    "Keep individual choices while changing Include presets",
    ({ Given, When, Then, And }) => {
      Given("an empty workspace for a new project", async () => {
        workspace = await mkdtemp(join(tmpdir(), "agent-stack-screen-choice-"));
      });
      When(
        "I open Medium and Control plane with ESLint, a danger rating, and Health removed",
        async () => {
          screen = await runScreen(
            workspace,
            [
              "--preset",
              "medium,control-plane",
              "--without",
              "control-plane-health",
              "--features",
              "eslint",
              "--danger",
              "8",
            ],
            [],
          );
          expect(screen).toContain("Control plane");
        },
      );
      And("I add UI kit on the configurator and open Review", async () => {
        screen = await runScreen(
          workspace,
          [
            "--preset",
            "medium,control-plane",
            "--without",
            "control-plane-health",
            "--features",
            "eslint",
            "--danger",
            "8",
          ],
          ["down", "right", "right", "space", "enter"],
        );
      });
      Then("Review keeps ESLint, the rating suggestions, and Control plane without Health", () => {
        expect(screen).toContain("Review");
        expect(screen).toContain("UI kit");
        expect(screen).toContain("without Health");
        expect(screen).toContain("ESLint");
        expect(screen).toContain("Typed errors");
        expect(screen).toContain("Mutation testing");
      });
    },
  );
});
