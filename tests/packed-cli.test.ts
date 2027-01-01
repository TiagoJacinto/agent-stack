import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

describe("packed CLI runtime contract", () => {
  it("bundles OpenTUI so Node 24 npm installs keep flag-only and Bun interactive use", async () => {
    const packageJson = JSON.parse(await readFile("package.json", "utf8")) as {
      engines?: { node?: string };
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      bundleDependencies?: readonly string[];
    };

    expect(packageJson.engines?.node).toBe(">=24");
    expect(packageJson.dependencies?.["@opentui/core"]).toBe("0.9.19");
    expect(packageJson.dependencies?.["@opentui/react"]).toBe("0.9.19");
    expect(packageJson.bundleDependencies).toEqual(["@opentui/core", "@opentui/react", "react"]);
    expect(packageJson.optionalDependencies?.["@opentui/core"]).toBeUndefined();
    expect(packageJson.optionalDependencies?.["@opentui/core-linux-x64"]).toBe("0.9.19");
  });
});
