import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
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

async function createWithoutPnpm(name: string, workspace: string, temporary: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(
      process.execPath,
      [cli, "--name", name, "--preset", "minimum", "--package-manager", "pnpm"],
      {
        cwd: workspace,
        env: {
          ...process.env,
          PATH: pathWithoutPnpm(),
          TMPDIR: temporary,
        },
        timeout: 30_000,
      },
    );
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk: Buffer) => (output.stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output.stderr += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => done({ code, ...output }));
  });
}

describe("pnpm bootstrap", () => {
  it("creates a project from a cold temp directory when pnpm is absent", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "agent-stack-pnpm-cold-"));
    const temporary = await mkdtemp(join(tmpdir(), "agent-stack-pnpm-tmp-"));
    try {
      const result = await createWithoutPnpm("cold-project", workspace, temporary);
      expect(result.code, `${result.stdout}${result.stderr}`).toBe(0);
      expect(result.stdout).toContain("Fetching pnpm@");
      expect(await readdir(temporary)).toEqual([]);
      expect(await readdir(workspace)).toContain("cold-project");
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("lets concurrent first runs fetch pnpm independently", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "agent-stack-pnpm-concurrent-"));
    const workspaces = await Promise.all(
      [0, 1].map(() => mkdtemp(join(tmpdir(), "agent-stack-pnpm-parallel-"))),
    );
    try {
      const results = await Promise.all(
        workspaces.map((workspace, index) =>
          createWithoutPnpm(`parallel-${index}`, workspace, temporary),
        ),
      );
      for (const [index, result] of results.entries()) {
        expect(result.code, `${result.stdout}${result.stderr}`).toBe(0);
        expect(await readdir(workspaces[index] ?? "")).toContain(`parallel-${index}`);
      }
      expect(await readdir(temporary)).toEqual([]);
    } finally {
      await Promise.all(
        workspaces.map((workspace) => rm(workspace, { recursive: true, force: true })),
      );
      await rm(temporary, { recursive: true, force: true });
    }
  });
});
