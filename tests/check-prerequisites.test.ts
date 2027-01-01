import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { describe, expect, it } from "vitest";

function which(name: string): string | undefined {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (directory === "") continue;
    const candidate = join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function pathWithoutPnpm(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "agent-stack-no-pnpm-path-"));
  for (const name of ["bun", "bash", "node", "python3"]) {
    const found = which(name);
    if (found !== undefined) await symlink(found, join(directory, name));
  }
  return directory;
}

async function run(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn(command, [...args], {
      cwd: process.cwd(),
      env,
      timeout: 20_000,
    });
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk: Buffer) => (output.stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output.stderr += chunk.toString()));
    child.once("error", reject);
    child.once("close", (code) => done({ code, ...output }));
  });
}

describe("bun run check prerequisites", () => {
  it("stops with one pnpm diagnostic before the suite when pnpm is absent", async () => {
    const isolated = await pathWithoutPnpm();
    const env = { ...process.env, PATH: isolated };
    const script = await run("bash", ["scripts/require-pnpm-for-check.sh"], env);
    const scriptOutput = `${script.stdout}${script.stderr}`;
    expect(script.code, scriptOutput).toBe(1);
    expect(scriptOutput.trim().split("\n")).toEqual([
      "bun run check needs pnpm on PATH.",
      "Install pnpm 10.11.0, then rerun bun run check:",
      "  npm install -g pnpm@10.11.0",
    ]);

    const result = await run("bun", ["run", "check"], env);
    const output = `${result.stdout}${result.stderr}`;
    expect(result.code, output).toBe(1);
    expect(output).toContain("bun run check needs pnpm on PATH.");
    expect(output).toContain("npm install -g pnpm@10.11.0");
    expect(output).not.toContain("Checking formatting");
    expect(output).not.toContain("vitest");
    expect(output).not.toContain("Failed Tests");
  });
});
