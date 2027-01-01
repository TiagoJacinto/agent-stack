import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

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
});
