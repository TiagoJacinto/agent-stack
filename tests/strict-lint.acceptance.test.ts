import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, it } from "vitest";

const executeFile = promisify(execFile);
const packageManagers = {
  bun: ["bun"],
  pnpm: ["npm", "exec", "--yes", "pnpm@10.11.0", "--"],
} as const;

/** The features of a new project, then those of each merge into it. */
const orders = [
  [["strict-lint", "ultracite"]],
  [["strict-lint"], ["ultracite"]],
  [["ultracite"], ["strict-lint"]],
];

describe("strict linting with Ultracite", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-stack-strict-lint-"));
  });
  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const run = async (command: readonly string[], cwd: string): Promise<void> => {
    const [file = "", ...args] = command;
    try {
      await executeFile(file, args, { cwd, maxBuffer: 10 * 1024 * 1024, timeout: 150_000 });
    } catch (error) {
      const { stdout, stderr } = error as { readonly stdout?: string; readonly stderr?: string };
      throw new Error(`${command.join(" ")} failed:\n${stdout ?? ""}${stderr ?? ""}`, {
        cause: error,
      });
    }
  };

  it.each(
    (["pnpm", "bun"] as const).flatMap((packageManager) =>
      orders.map((order) => ({ packageManager, order })),
    ),
  )(
    "passes the project's own format and lint checks with $packageManager: $order",
    async ({ packageManager, order: [created = [], ...merged] }) => {
      const cli = (args: readonly string[], features: readonly string[]): Promise<void> =>
        run(
          [
            process.execPath,
            resolve("dist/cli.js"),
            ...args,
            "--no-interactive",
            "--package-manager",
            packageManager,
            "--features",
            features.join(","),
          ],
          workspace,
        );
      const project = join(workspace, "project");

      await cli(["create", "--name", "project"], ["oxfmt", ...created]);
      for (const features of merged) await cli(["merge", "project"], features);

      await run([...packageManagers[packageManager], "install"], project);
      await run([...packageManagers[packageManager], "run", "check"], project);
    },
    180_000,
  );
});
