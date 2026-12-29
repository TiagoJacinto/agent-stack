import type { ProjectCheck } from "./project-template.js";

type Scripts = Readonly<Record<string, string>>;
type Command = readonly string[];
type CheckTool = ProjectCheck["tool"];

/**
 * How to tell from its arguments that a tool checks the whole project with the merged config. Only
 * options known to leave that check as it is are listed: with any other, it may not run.
 */
interface Invocation {
  readonly name: string;
  /** Harmless options that stand alone. With `=value` they may mean something else. */
  readonly flags: readonly string[];
  /** Harmless options followed by a value, which is not a path. */
  readonly valued: readonly string[];
  readonly accepts: (positionals: readonly string[], options: readonly string[]) => boolean;
}

/**
 * Only the project's folder or `src` itself, as any pattern may leave files out: the shell expands
 * even `src/**` without the names that start with a dot. A `!` anywhere, escaped or not, may exclude.
 */
const coversSource = (paths: readonly string[]): boolean =>
  !paths.some((path) => path.includes("!")) &&
  (paths.length === 0 || paths.some((path) => /^(?:\.\/?|(?:\.\/)?src\/?)$/.test(path)));

const invocations: Readonly<Record<CheckTool, Invocation>> = {
  oxfmt: {
    name: "Oxfmt",
    flags: ["--check"],
    valued: ["--threads"],
    accepts: (paths, options) => options.includes("--check") && coversSource(paths),
  },
  oxlint: {
    name: "Oxlint",
    // Not `--warn`: it turns an error of the merged config into a warning, which does not fail.
    flags: [
      "--quiet",
      "--silent",
      "--deny-warnings",
      "--type-aware",
      "--type-check",
      "--no-ignore",
      "--disable-nested-config",
      "--report-unused-disable-directives",
    ],
    valued: ["-D", "--deny", "--max-warnings", "-f", "--format", "--threads"],
    accepts: coversSource,
  },
  eslint: {
    name: "ESLint",
    flags: [
      "--quiet",
      "--cache",
      "--color",
      "--no-color",
      "--no-inline-config",
      "--no-warn-ignored",
      "--no-error-on-unmatched-pattern",
      "--report-unused-disable-directives",
    ],
    valued: [
      "--ext",
      "--max-warnings",
      "-f",
      "--format",
      "-o",
      "--output-file",
      "--concurrency",
      "--cache-location",
      "--cache-strategy",
    ],
    accepts: coversSource,
  },
  tsc: {
    name: "TypeScript",
    // The value of `--project` is checked as a path below.
    flags: [
      "-p",
      "--project",
      "--noEmit",
      "--pretty",
      "--strict",
      "--incremental",
      "--diagnostics",
      "--extendedDiagnostics",
    ],
    valued: ["--outDir", "--tsBuildInfoFile"],
    accepts: (paths, options) =>
      options.some((option) => option === "-p" || option === "--project")
        ? paths.length === 1 && /^(?:\.\/?|(?:\.\/)?tsconfig\.json)$/.test(paths[0] ?? "")
        : paths.length === 0,
  },
  vite: {
    name: "Vite",
    flags: ["--emptyOutDir", "--sourcemap", "--manifest"],
    valued: ["-m", "--mode", "-l", "--logLevel", "--outDir", "--assetsDir", "--base"],
    accepts: ([command, ...rest]) => command === "build" && rest.length === 0,
  },
  vitest: {
    name: "Vitest",
    flags: [
      "--run",
      "--coverage",
      "--passWithNoTests",
      "--silent",
      "--no-color",
      "--hideSkippedTests",
      "--logHeapUsage",
      "--no-file-parallelism",
    ],
    valued: [
      "--reporter",
      "--outputFile",
      "--pool",
      "--maxWorkers",
      "--minWorkers",
      "--maxConcurrency",
      "--testTimeout",
      "--hookTimeout",
      "--bail",
    ],
    accepts: ([command = "run", ...rest]) => command === "run" && rest.length === 0,
  },
  stryker: {
    name: "Stryker",
    flags: [],
    valued: ["-c", "--concurrency", "--reporters", "--logLevel"],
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

/**
 * Whether a script starts a tool in any way, such as `pnpm dlx stryker run`, also when that may not
 * check the whole project. Scripts that it calls count too.
 */
export function startsTool(
  tool: CheckTool,
  scripts: Scripts,
  name: string,
  callers: readonly string[] = [],
): boolean {
  if (!Object.hasOwn(scripts, name) || callers.includes(name)) return false;
  return separateCommands(shellTokens(scripts[name] ?? "")).some((command) => {
    const called = calledScript(command);
    return called !== undefined && Object.hasOwn(scripts, called.name)
      ? startsTool(tool, scripts, called.name, [...callers, name])
      : !["echo", "printf"].includes(command[0] ?? "") &&
          command.some((word) => programName(word) === tool);
  });
}

/** `stryker` for `node_modules/.bin/stryker`, `stryker.js` and `stryker@10`. */
const programName = (word: string): string =>
  word.replace(/^.*\//, "").replace(/(?:\.[cm]?js|@.*)$/, "");

function invokes(tool: CheckTool, command: Command): boolean {
  const [program = "", ...args] = withoutRunner(command);
  if (program.replace(/^(?:\.\/)?node_modules\/\.bin\//, "") !== tool) return false;
  const { flags, valued, accepts } = invocations[tool];
  const options = args.filter((arg) => arg.startsWith("-"));
  const positionals = args.filter(
    (arg, index) => !arg.startsWith("-") && !valued.includes(args[index - 1] ?? ""),
  );
  return (
    options.every(
      (option) => flags.includes(option) || valued.includes(option.replace(/=.*/s, "")),
    ) && accepts(positionals, options)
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

/** Options that make npm run the script of another package. */
const npmElsewhere = ["-w", "--workspace", "-ws", "--workspaces", "--prefix", "-C"];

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
  if (name.startsWith("-")) return undefined;
  if (manager !== "npm") return { name, args: args.filter((arg) => arg !== "--") };
  // npm takes the options before `--` for itself, and passes on the rest.
  const separator = args.includes("--") ? args.indexOf("--") : args.length;
  const before = args.slice(0, separator);
  if (before.some((arg) => npmElsewhere.includes(arg.replace(/=.*/s, "")))) return undefined;
  return {
    name,
    args: [...before.filter((arg) => !arg.startsWith("-")), ...args.slice(separator + 1)],
  };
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
  const onlyChained = tokens.every((token) => typeof token === "string" || token.operator === "&&");
  return onlyChained ? separateCommands(tokens) : undefined;
}

/** The commands between the operators, whatever these are. */
function separateCommands(tokens: readonly Token[]): readonly Command[] {
  const breaks = tokens.flatMap((token, index) => (typeof token === "string" ? [] : [index]));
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
