import type { ProjectCheck } from "./project-template.js";

type Scripts = Readonly<Record<string, string>>;
type Command = readonly string[];
type CheckTool = ProjectCheck["tool"];

/** How to tell from its arguments that a tool checks the whole project with the merged config. */
interface Invocation {
  readonly name: string;
  /** Options followed by a value, which is not a path. */
  readonly valued: readonly string[];
  /** Options that make the tool do something else, or check with other settings or less code. */
  readonly refused: readonly string[];
  readonly accepts: (positionals: readonly string[], options: readonly string[]) => boolean;
}

const coversSource = (paths: readonly string[]): boolean =>
  paths.length === 0 || paths.some((path) => /^(?:\.\/?|(?:\.\/)?src(?:\/(?:\*.*)?)?)$/.test(path));

const invocations: Readonly<Record<CheckTool, Invocation>> = {
  oxfmt: {
    name: "Oxfmt",
    valued: ["--threads"],
    refused: ["-c", "--config", "--ignore-path"],
    accepts: (paths, options) => options.includes("--check") && coversSource(paths),
  },
  oxlint: {
    name: "Oxlint",
    valued: ["-D", "--deny", "-W", "--warn", "--max-warnings", "-f", "--format", "--threads"],
    refused: [
      "-c",
      "--config",
      "-A",
      "--allow",
      "--ignore-path",
      "--ignore-pattern",
      "--init",
      "--rules",
      "--print-config",
      "--lsp",
    ],
    accepts: coversSource,
  },
  eslint: {
    name: "ESLint",
    valued: ["--ext", "--max-warnings", "-f", "--format", "-o", "--output-file", "--concurrency"],
    refused: [
      "-c",
      "--config",
      "--no-config-lookup",
      "--ignore-pattern",
      "--init",
      "--print-config",
      "--inspect-config",
      "--env-info",
    ],
    accepts: coversSource,
  },
  tsc: {
    name: "TypeScript",
    valued: [],
    refused: [
      "-b",
      "--build",
      "-w",
      "--watch",
      "--init",
      "--showConfig",
      "--listFilesOnly",
      "--noCheck",
    ],
    accepts: (paths, options) =>
      options.some((option) => option === "-p" || option === "--project")
        ? paths.length === 1 && /^(?:\.\/?|(?:\.\/)?tsconfig\.json)$/.test(paths[0] ?? "")
        : paths.length === 0,
  },
  vite: {
    name: "Vite",
    valued: ["-m", "--mode", "-l", "--logLevel", "--outDir"],
    refused: ["-c", "--config", "-w", "--watch"],
    accepts: ([command, ...rest]) => command === "build" && rest.length === 0,
  },
  vitest: {
    name: "Vitest",
    valued: ["--reporter", "--pool", "--maxWorkers", "--testTimeout"],
    refused: [
      "-c",
      "--config",
      "-r",
      "--root",
      "--dir",
      "--project",
      "-t",
      "--testNamePattern",
      "-w",
      "--watch",
      "--exclude",
      "--changed",
      "--shard",
      "--mode",
    ],
    accepts: ([command = "run", ...rest]) => command === "run" && rest.length === 0,
  },
  stryker: {
    name: "Stryker",
    valued: ["-c", "--concurrency", "--reporters", "--logLevel"],
    refused: ["-m", "--mutate", "--dryRunOnly"],
    accepts: ([command, config = "stryker.config.mjs", ...rest]) =>
      command === "run" && /^(?:\.\/)?stryker\.config\.mjs$/.test(config) && rest.length === 0,
  },
};

/**
 * One line for each check that `check`, or `mutation` for mutation testing, does not run, with the
 * script to change and the command to add. A check that may not run counts as one that does not.
 */
export function missingChecks(
  scripts: Scripts,
  checks: readonly ProjectCheck[],
  scriptCommand: (script: string) => string,
): readonly string[] {
  return checks.flatMap(({ tool, script, command }) => {
    const entry = tool === "stryker" ? script : "check";
    if (runs(tool, scripts, entry)) return [];
    const [kept, addition] = runs(tool, scripts, script)
      ? [entry, scriptCommand(script)]
      : [reachable(scripts, entry).scripts.includes(script) ? script : entry, command];
    return [
      `package.json: the kept script "${kept}" does not run ${invocations[tool].name}. Add "${addition}" to it.`,
    ];
  });
}

function runs(tool: CheckTool, scripts: Scripts, script: string): boolean {
  return reachable(scripts, script).commands.some((command) => invokes(tool, command));
}

function invokes(tool: CheckTool, command: Command): boolean {
  const [program = "", ...args] = withoutRunner(command);
  if (program.replace(/^(?:\.\/)?node_modules\/\.bin\//, "") !== tool) return false;
  const { valued, refused, accepts } = invocations[tool];
  const options = args.flatMap((arg) => (arg.startsWith("-") ? [arg.replace(/=.*/, "")] : []));
  const positionals = args.filter(
    (arg, index) => !arg.startsWith("-") && !valued.includes(args[index - 1] ?? ""),
  );
  const asksOnly = ["-h", "--help", "-v", "-V", "--version"];
  return (
    !options.some((option) => refused.includes(option) || asksOnly.includes(option)) &&
    accepts(positionals, options)
  );
}

/** Every script that `name` runs, itself included, and the commands these come down to. */
function reachable(
  scripts: Scripts,
  name: string,
  args: Command = [],
  callers: readonly string[] = [],
): { readonly scripts: readonly string[]; readonly commands: readonly Command[] } {
  const script = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
  if (typeof script !== "string" || callers.includes(name)) return { scripts: [], commands: [] };
  const found = decisiveCommands(script);
  const parts = found.commands.map((command, index) => {
    const extended =
      found.complete && index === found.commands.length - 1 ? [...command, ...args] : command;
    const call = calledScript(extended);
    return call === undefined || !Object.hasOwn(scripts, call.name)
      ? { scripts: [], commands: [extended] }
      : reachable(scripts, call.name, call.args, [...callers, name]);
  });
  return {
    scripts: [name, ...parts.flatMap((part) => part.scripts)],
    commands: parts.flatMap((part) => part.commands),
  };
}

/** The script that a package manager command runs, if it is one that is surely understood. */
function calledScript(
  command: Command,
): { readonly name: string; readonly args: Command } | undefined {
  const [manager = "", ...rest] = withoutEnvironment(command);
  if (!["pnpm", "bun", "npm", "yarn"].includes(manager)) return undefined;
  const words = rest.slice(
    Math.max(
      0,
      rest.findIndex((word) => !["-s", "--silent", "--bun"].includes(word)),
    ),
  );
  const explicit = words[0] === "run" || (manager !== "bun" && words[0] === "run-script");
  const [name = "", ...args] = explicit
    ? words.slice(1).filter((word, index) => index > 0 || !["-s", "--silent"].includes(word))
    : words;
  // `bun test` and `bun build` are commands of Bun itself, and npm runs few scripts without `run`.
  const own = { bun: ["test", "build"], npm: [name].filter((word) => word !== "test") }[manager];
  if (!explicit && own?.includes(name)) return undefined;
  return name.startsWith("-") ? undefined : { name, args: args.filter((arg) => arg !== "--") };
}

const runners = [
  ["pnpm", "exec"],
  ["npm", "exec"],
  ["yarn", "exec"],
  ["bun", "run"],
  ["bun", "x"],
  ["npx"],
  ["bunx"],
  ["pnpm"],
  ["yarn"],
];

/** Drops what only starts a tool, as in `npx oxlint`. */
function withoutRunner(command: Command): Command {
  const words = withoutEnvironment(command);
  const runner = runners.find((prefix) => prefix.every((word, index) => words[index] === word));
  if (runner === undefined) return words;
  const rest = words.slice(runner.length);
  const start = rest.findIndex(
    (word) => !["--", "--bun", "-y", "--yes", "--no", "--no-install"].includes(word),
  );
  return start < 0 ? [] : rest.slice(start);
}

function withoutEnvironment(command: Command): Command {
  const words = command[0] === "cross-env" ? command.slice(1) : command;
  const start = words.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word));
  return start < 0 ? [] : words.slice(start);
}

/**
 * The commands of a shell script that surely run in the project's folder and fail the script when
 * they fail. `complete` tells whether they include its last one, which receives extra arguments.
 */
function decisiveCommands(script: string): {
  readonly commands: readonly Command[];
  readonly complete: boolean;
} {
  const tokens = shellTokens(script);
  const lastEnd = tokens.findLastIndex(
    (token) => typeof token !== "string" && token.operator === ";",
  );
  const chain = chainedCommands(tokens.slice(lastEnd + 1));
  // Pipes, `||`, `&`, subshells and redirections: what happens is no longer certain.
  if (chain === undefined) return { commands: [], complete: false };
  const leaves = chain.findIndex(([first = ""]) =>
    ["cd", "pushd", "exit", "exec", "return", "!"].includes(first),
  );
  return leaves < 0
    ? { commands: chain, complete: true }
    : { commands: chain.slice(0, leaves), complete: false };
}

type Token = string | { readonly operator: string };

/** The commands joined by `&&`, unless anything else joins them. */
function chainedCommands(tokens: readonly Token[]): readonly Command[] | undefined {
  const breaks = tokens.flatMap((token, index) => (typeof token === "string" ? [] : [index]));
  const onlyChained = tokens.every((token) => typeof token === "string" || token.operator === "&&");
  if (!onlyChained) return undefined;
  return [...breaks, tokens.length].map((end, index) =>
    tokens
      .slice(index === 0 ? 0 : (breaks[index - 1] ?? 0) + 1, end)
      .filter((token) => typeof token === "string"),
  );
}

function shellTokens(script: string): readonly Token[] {
  const pattern =
    /(?<comment>(?<!\S)#[^\n]*)|(?<operator>&&|\|\||[;\n]|[&|()<>`]|\$\()|(?<word>(?:"(?:\\[\s\S]|[^"\\`$])*"|'[^']*'|\\[\s\S]|\$(?!\()|[^\s"'\\$;&|()<>`])+)|(?<unknown>\S)/g;
  return [...script.trim().matchAll(pattern)].flatMap(({ groups = {} }): readonly Token[] => {
    if (groups["comment"] !== undefined) return [];
    if (groups["word"] !== undefined) {
      return [groups["word"].replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, "$1$2")];
    }
    const operator = groups["operator"] ?? "unknown";
    return [{ operator: operator === "\n" ? ";" : operator }];
  });
}
