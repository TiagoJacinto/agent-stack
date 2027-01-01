import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

const cli = resolve("dist/cli.js");

function pathWithoutPnpm(): string {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "" && !existsSync(join(directory, "pnpm")))
    .join(delimiter);
}

async function runCli(
  args: readonly string[],
  workspace: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: workspace,
      env,
      timeout: 30_000,
    });
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk: Buffer) => (output.stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output.stderr += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => done({ code, ...output }));
  });
}

describe("missing pnpm and failed install", () => {
  it("keeps the generated project and exits 1 when pnpm is absent", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-missing-pnpm-"));
    try {
      const result = await runCli(
        ["--name", "kept-project", "--preset", "minimum", "--package-manager", "pnpm"],
        workspace,
        { ...process.env, PATH: pathWithoutPnpm() },
      );
      const output = `${result.stdout}${result.stderr}`;
      expect(result.code, output).toBe(1);
      expect(output).toContain("pnpm is not on PATH");
      expect(output).toContain("npm install -g pnpm@10.11.0");
      expect(output).toContain("pnpm install");
      expect(output).toContain("pnpm check");
      expect(output).not.toContain("Fetching pnpm@");
      expect(await readdir(workspace)).toContain("kept-project");
      expect(existsSync(join(workspace, "kept-project", "package.json"))).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("deletes nothing when install fails", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-failed-install-"));
    const fakeBin = await mkdtemp(join(tmpdir(), "agent-stack-fake-pnpm-"));
    const existing = join(workspace, "existing-empty");
    try {
      await mkdir(existing);
      await writeFile(join(fakeBin, "pnpm"), "#!/bin/sh\necho install failed >&2\nexit 1\n");
      await chmod(join(fakeBin, "pnpm"), 0o755);
      const env = {
        ...process.env,
        PATH: `${fakeBin}${delimiter}${pathWithoutPnpm()}`,
      };
      const created = await runCli(
        ["--name", "failed-project", "--preset", "minimum", "--package-manager", "pnpm"],
        workspace,
        env,
      );
      const createdOutput = `${created.stdout}${created.stderr}`;
      expect(created.code, createdOutput).toBe(1);
      expect(createdOutput).toContain("The project remains at");
      expect(createdOutput).toContain("pnpm install");
      expect(existsSync(join(workspace, "failed-project", "package.json"))).toBe(true);

      const reused = await runCli(
        ["--name", "existing-empty", "--preset", "minimum", "--package-manager", "pnpm"],
        workspace,
        env,
      );
      const reusedOutput = `${reused.stdout}${reused.stderr}`;
      expect(reused.code, reusedOutput).toBe(1);
      expect(existsSync(existing)).toBe(true);
      expect(existsSync(join(existing, "package.json"))).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(fakeBin, { recursive: true, force: true });
    }
  });

  it("merges a Bun project without --package-manager and keeps Bun", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-bun-merge-"));
    try {
      const created = await runCli(
        ["--name", "bun-project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const merged = await runCli(
        ["merge", "bun-project", "--preset", "minimum"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("--package-manager bun");
      expect(output).not.toContain("configured to use bun");
      const workflow = await readFile(
        join(workspace, "bun-project", ".github/workflows/ci.yml"),
        "utf8",
      );
      expect(workflow).toContain("bun install");
      expect(workflow).not.toContain("pnpm install");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("merges a Bun project with no manifest and keeps Bun", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-bun-merge-nomanifest-"));
    try {
      const created = await runCli(
        ["--name", "bun-project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      await rm(join(workspace, "bun-project", ".agent-stack", "manifest.json"));
      const merged = await runCli(
        ["merge", "bun-project", "--preset", "minimum"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("--package-manager bun");
      expect(output).not.toContain("configured to use bun");
      const packageJson = JSON.parse(
        await readFile(join(workspace, "bun-project", "package.json"), "utf8"),
      ) as { packageManager: string };
      expect(packageJson.packageManager).toBe("bun@1.3.14");
      const workflow = await readFile(
        join(workspace, "bun-project", ".github/workflows/ci.yml"),
        "utf8",
      );
      expect(workflow).toContain("bun install");
      expect(workflow).not.toContain("pnpm install");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("merges a manifest-less Bun project from bun.lock when packageManager is absent", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-bun-merge-lock-"));
    try {
      const created = await runCli(
        ["--name", "bun-project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "bun-project");
      await rm(join(project, ".agent-stack", "manifest.json"));
      const packageJson = JSON.parse(await readFile(join(project, "package.json"), "utf8")) as {
        packageManager?: string;
      };
      delete packageJson.packageManager;
      await writeFile(join(project, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`);
      expect(existsSync(join(project, "bun.lock")) || existsSync(join(project, "bun.lockb"))).toBe(
        true,
      );
      const merged = await runCli(
        ["merge", "bun-project", "--preset", "minimum"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("--package-manager bun");
      const workflow = await readFile(join(project, ".github/workflows/ci.yml"), "utf8");
      expect(workflow).toContain("bun install");
      expect(workflow).not.toContain("pnpm install");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("keeps Oxlint when merging ultracite into a Bun project", { timeout: 60_000 }, async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-bun-ultracite-"));
    try {
      const created = await runCli(
        ["--name", "bun-project", "--features", "none", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const before = JSON.parse(
        await readFile(join(workspace, "bun-project", "package.json"), "utf8"),
      ) as { devDependencies?: Record<string, string> };
      expect(before.devDependencies ?? {}).not.toHaveProperty("oxlint");
      const merged = await runCli(
        ["merge", "bun-project", "--features", "ultracite"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("using bun");
      expect(output).toContain("--package-manager bun");
      const packageJson = JSON.parse(
        await readFile(join(workspace, "bun-project", "package.json"), "utf8"),
      ) as { devDependencies: Record<string, string>; scripts: Record<string, string> };
      expect(packageJson.devDependencies).toHaveProperty("oxlint");
      expect(packageJson.devDependencies).toHaveProperty("ultracite");
      expect(packageJson.scripts.lint).toContain("oxlint");
      expect(existsSync(join(workspace, "bun-project", "oxlint.config.ts"))).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it(
    "keeps the merge screen open while a relative or absolute directory is typed",
    { timeout: 60_000 },
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-type-"));
      try {
        const created = await runCli(
          ["--name", "proj", "--preset", "minimum", "--package-manager", "bun"],
          workspace,
          process.env,
        );
        expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
        const relative = await runMergePty(workspace, ["tab", "backspace", "p", "r", "o", "j"]);
        expect(relative.alive, relative.screen).toBe(true);
        expect(relative.screen).toContain("Merge agent stack");
        expect(relative.screen).toContain("proj");
        expect(relative.screen).toContain("auto (bun)");
        expect(relative.screen).not.toContain("[x] pnpm");
        expect(relative.screen).not.toContain("typescript-node-pnpm");
        const absolutePath = join(workspace, "proj");
        const absolute = await runMergePty(workspace, [
          "tab",
          "backspace",
          ...absolutePath.split(""),
        ]);
        expect(absolute.alive, absolute.screen).toBe(true);
        expect(absolute.screen).toContain("Merge agent stack");
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["bun", "pnpm"],
    ["pnpm", "bun"],
  ] as const)(
    "refuses to switch a %s project to %s from the merge screen",
    { timeout: 60_000 },
    async (createdWith, chosen) => {
      const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-override-"));
      try {
        const created = await runCli(
          ["--name", "project", "--preset", "minimum", "--package-manager", createdWith],
          workspace,
          process.env,
        );
        expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
        const before = await readFile(join(workspace, "project", "package.json"), "utf8");
        const cycles =
          chosen === "bun" ? ["tab", "tab", "right"] : ["tab", "tab", "right", "right"];
        const merged = await runMergePty(
          workspace,
          [...cycles, "tab", "right", "enter", "enter"],
          ["merge", "project"],
          60_000,
        );
        expect(merged.code, merged.output).not.toBe(0);
        expect(merged.output).toContain(`This project uses ${createdWith}`);
        expect(merged.output).toContain(`switch the package manager to ${chosen}`);
        expect(await readFile(join(workspace, "project", "package.json"), "utf8")).toBe(before);
        const manifest = JSON.parse(
          await readFile(join(workspace, "project", ".agent-stack/manifest.json"), "utf8"),
        ) as { packageManager: string };
        expect(manifest.packageManager).toBe(createdWith);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it("refuses --package-manager pnpm on a Bun project before writing", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-refuse-"));
    try {
      const created = await runCli(
        ["--name", "bun-project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const before = await readFile(join(workspace, "bun-project", "package.json"), "utf8");
      const merged = await runCli(
        ["merge", "bun-project", "--preset", "minimum", "--package-manager", "pnpm"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).not.toBe(0);
      expect(output).toContain("This project uses bun");
      expect(output).toContain(".agent-stack/manifest.json");
      expect(output).toContain("switch the package manager to pnpm");
      expect(await readFile(join(workspace, "bun-project", "package.json"), "utf8")).toBe(before);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it(
    "shows auto on the merge screen and review instead of claiming pnpm",
    { timeout: 60_000 },
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-auto-"));
      try {
        const created = await runCli(
          ["--name", "proj", "--preset", "minimum", "--package-manager", "bun"],
          workspace,
          process.env,
        );
        expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
        const opened = await runMergePty(workspace, [], ["merge", "proj"]);
        expect(opened.alive, opened.screen).toBe(true);
        expect(opened.screen).toContain("auto (bun)");
        expect(opened.screen).not.toContain("[x] pnpm");
        expect(opened.screen).not.toContain("typescript-node-pnpm");
        const reviewed = await runMergePty(workspace, ["enter"], ["merge", "proj"]);
        expect(reviewed.alive, reviewed.screen).toBe(true);
        expect(reviewed.screen).toContain("Review and merge");
        expect(reviewed.screen).toContain("Package manager: auto (bun)");
        expect(reviewed.screen).not.toContain("typescript-node-pnpm");
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it("names the manifest when a hand-migrated Bun project is refused", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-migrated-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "pnpm"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      const packageJson = JSON.parse(await readFile(join(project, "package.json"), "utf8")) as {
        packageManager?: string;
      };
      packageJson.packageManager = "bun@1.3.14";
      await writeFile(join(project, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`);
      const before = await readFile(join(project, "package.json"), "utf8");
      const merged = await runCli(
        ["merge", "project", "--features", "oxlint", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).not.toBe(0);
      expect(output).toContain("This project uses pnpm (from .agent-stack/manifest.json)");
      expect(output).toContain("switch the package manager to bun");
      expect(await readFile(join(project, "package.json"), "utf8")).toBe(before);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("lets --package-manager pnpm decide when both lockfiles are present", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-both-locks-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await stripStrongerPackageManagerHints(project);
      await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      expect(existsSync(join(project, "bun.lock")) || existsSync(join(project, "bun.lockb"))).toBe(
        true,
      );
      const merged = await runCli(
        ["merge", "project", "--features", "oxlint", "--package-manager", "pnpm"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("using pnpm");
      expect(output).toContain("--package-manager pnpm");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("lets --package-manager bun decide when both lockfiles are present", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-both-locks-bun-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await stripStrongerPackageManagerHints(project);
      await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      const merged = await runCli(
        ["merge", "project", "--features", "oxlint", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("using bun");
      expect(output).toContain("--package-manager bun");
      const packageJson = JSON.parse(await readFile(join(project, "package.json"), "utf8")) as {
        packageManager: string;
      };
      expect(packageJson.packageManager).toBe("bun@1.3.14");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("refuses auto merge when both lockfiles are present and leaves files unchanged", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-both-locks-auto-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await stripStrongerPackageManagerHints(project);
      await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      const before = await hashProjectFiles(project);
      const merged = await runCli(
        ["merge", "project", "--features", "oxfmt"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).not.toBe(0);
      expect(output).toContain("bun.lock");
      expect(output).toContain("pnpm-lock.yaml");
      expect(output).toContain("--package-manager");
      expect(await hashProjectFiles(project)).toEqual(before);
      expect(existsSync(join(project, ".agent-stack", "manifest.json"))).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each([
    ["bun", "bun"],
    ["pnpm", "pnpm"],
  ] as const)(
    "auto-detects a %s-only lockfile after stronger hints are removed",
    async (createdWith, expected) => {
      const workspace = await mkdtemp(join(tmpdir(), `agent-stack-merge-${createdWith}-lock-`));
      try {
        const created = await runCli(
          ["--name", "project", "--preset", "minimum", "--package-manager", createdWith],
          workspace,
          process.env,
        );
        expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
        const project = join(workspace, "project");
        await stripStrongerPackageManagerHints(project);
        if (createdWith === "pnpm") {
          expect(existsSync(join(project, "pnpm-lock.yaml"))).toBe(true);
          expect(
            existsSync(join(project, "bun.lock")) || existsSync(join(project, "bun.lockb")),
          ).toBe(false);
        } else {
          expect(
            existsSync(join(project, "bun.lock")) || existsSync(join(project, "bun.lockb")),
          ).toBe(true);
          expect(existsSync(join(project, "pnpm-lock.yaml"))).toBe(false);
        }
        const merged = await runCli(
          ["merge", "project", "--features", "oxlint"],
          workspace,
          process.env,
        );
        const output = `${merged.stdout}${merged.stderr}`;
        expect(merged.code, output).toBe(0);
        expect(output).toContain(`using ${expected}`);
        expect(output).toContain(`--package-manager ${expected}`);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it("refuses auto merge when bun.lockb and pnpm-lock.yaml are both present", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-lockb-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await stripStrongerPackageManagerHints(project);
      await rm(join(project, "bun.lock"), { force: true });
      await writeFile(join(project, "bun.lockb"), "lockb");
      await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      const before = await hashProjectFiles(project);
      const merged = await runCli(
        ["merge", "project", "--features", "oxfmt"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).not.toBe(0);
      expect(output).toContain("bun.lockb");
      expect(output).toContain("pnpm-lock.yaml");
      expect(await hashProjectFiles(project)).toEqual(before);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("lets a manifest decide when both lockfiles are present", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-manifest-locks-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      const merged = await runCli(
        ["merge", "project", "--features", "oxlint"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("using bun");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("lets package.json decide when both lockfiles are present", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-pkg-locks-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await rm(join(project, ".agent-stack", "manifest.json"), { force: true });
      await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      const merged = await runCli(
        ["merge", "project", "--features", "oxlint"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("using bun");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("defaults auto merge to pnpm when neither lockfile is present", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-no-locks-"));
    try {
      const created = await runCli(
        ["--name", "project", "--preset", "minimum", "--package-manager", "bun"],
        workspace,
        process.env,
      );
      expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
      const project = join(workspace, "project");
      await stripStrongerPackageManagerHints(project);
      await rm(join(project, "bun.lock"), { force: true });
      await rm(join(project, "bun.lockb"), { force: true });
      await rm(join(project, "pnpm-lock.yaml"), { force: true });
      const merged = await runCli(
        ["merge", "project", "--features", "oxlint"],
        workspace,
        process.env,
      );
      const output = `${merged.stdout}${merged.stderr}`;
      expect(merged.code, output).toBe(0);
      expect(output).toContain("using pnpm");
      expect(output).toContain("--package-manager pnpm");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it(
    "asks for an explicit package manager on the merge screen when both lockfiles exist",
    { timeout: 60_000 },
    async () => {
      const workspace = await mkdtemp(join(tmpdir(), "agent-stack-merge-both-locks-ui-"));
      try {
        const created = await runCli(
          ["--name", "proj", "--preset", "minimum", "--package-manager", "bun"],
          workspace,
          process.env,
        );
        expect(created.code, `${created.stdout}${created.stderr}`).toBe(0);
        const project = join(workspace, "proj");
        await stripStrongerPackageManagerHints(project);
        await writeFile(join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
        const before = await hashProjectFiles(project);
        const opened = await runMergePty(workspace, [], ["merge", "proj"]);
        expect(opened.alive, opened.screen).toBe(true);
        expect(opened.screen).toContain("choose pnpm or bun");
        expect(opened.screen).not.toContain("auto (detected from project)");
        expect(opened.screen).not.toContain("[x] pnpm");
        const reviewed = await runMergePty(workspace, ["enter"], ["merge", "proj"]);
        expect(reviewed.screen).toContain("choose pnpm or bun");
        expect(reviewed.screen).not.toContain("Package manager: auto (detected from project)");
        const refused = await runMergePty(workspace, ["enter", "enter"], ["merge", "proj"]);
        expect(refused.alive, refused.screen).toBe(true);
        expect(refused.screen).toContain("Choose pnpm or bun");
        expect(await hashProjectFiles(project)).toEqual(before);
        const chosen = await runMergePty(
          workspace,
          ["tab", "tab", "right", "enter", "enter"],
          ["merge", "proj"],
          60_000,
        );
        expect(chosen.code, chosen.output).toBe(0);
        expect(chosen.output).toContain("using bun");
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

async function stripStrongerPackageManagerHints(project: string): Promise<void> {
  await rm(join(project, ".agent-stack", "manifest.json"), { force: true });
  const packageJson = JSON.parse(await readFile(join(project, "package.json"), "utf8")) as {
    packageManager?: string;
  };
  delete packageJson.packageManager;
  await writeFile(join(project, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`);
}

async function hashProjectFiles(project: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  await walk(project, "");
  return hashes;

  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(path, relative);
        continue;
      }
      hashes[relative] = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
    }
  }
}

async function runMergePty(
  workspace: string,
  actions: readonly string[],
  args: readonly string[] = ["merge"],
  timeoutMs = 15_000,
): Promise<{ alive: boolean; code: number | null; screen: string; output: string }> {
  const script = `
import fcntl, os, pty, re, select, signal, struct, termios, time, sys
cwd, cli, timeout_ms = sys.argv[1], sys.argv[2], int(sys.argv[3])
args = sys.argv[4].split("\\x1f") if sys.argv[4] else []
actions = sys.argv[5:]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.environ["TERM"] = "xterm-256color"
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("bun", ["bun", cli, *args])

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
while time.time() < deadline and b"Merge agent stack" not in out:
    out += drain(0.2)
out += drain(0.5)
keys = {
    "tab": b"\\t",
    "backspace": b"\\x7f",
    "right": b"\\x1b[C",
    "enter": b"\\r",
    "preset-minimum": None,
}
for action in actions:
    if action == "preset-minimum":
        os.write(fd, b"\\t\\t\\t")
        out += drain(0.2)
        os.write(fd, b"\\x1b[C")
        out += drain(0.35)
        continue
    payload = keys.get(action, action.encode())
    os.write(fd, payload)
    out += drain(0.25)
try:
    alive = os.waitpid(pid, os.WNOHANG)[0] == 0
except ChildProcessError:
    alive = False
if alive and timeout_ms <= 15000:
    os.write(fd, b"\\x03")
    time.sleep(0.2)
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass
    status = 0
else:
    end = time.time() + timeout_ms / 1000
    status = None
    while time.time() < end:
        if select.select([fd], [], [], 0.2)[0]:
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                chunk = b""
            if chunk:
                out += chunk
        try:
            waited = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            status = 1
            break
        if waited[0] == pid:
            status = waited[1]
            break
    if status is None:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            status = os.waitpid(pid, 0)[1]
        except ChildProcessError:
            status = 1
print("ALIVE:" + ("1" if alive else "0"))
print(render(out))
print("---OUTPUT---")
sys.stdout.buffer.write(out)
raise SystemExit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
`;
  return new Promise((done, reject) => {
    const child = spawn(
      "python3",
      ["-c", script, workspace, cli, String(timeoutMs), args.join("\x1f"), ...actions],
      { cwd: workspace },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => {
      done({
        alive: stdout.includes("ALIVE:1"),
        code,
        screen: stdout,
        output: `${stdout}${stderr}`,
      });
    });
  });
}
