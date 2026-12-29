# create-agent-stack

`create-agent-stack` progressively scaffolds verified, agent-ready TypeScript projects.
The preset ladder supports Minimum, Low, Medium, High, and Maximum, plus individual feature selection.
Stricter checks can be added one by one: strict types (`strict-types`), strict linting (`strict-lint`), typed errors (`typed-errors`), property-based testing (`property-testing`), state-machine testing (`state-machine-testing`), and mutation testing (`mutation-testing`).

| Check | What it catches |
| --- | --- |
| `strict-types` | Missing returns, fallthrough cases, and swapped kinds of ID. |
| `strict-lint` | Unhandled promises, unsafe `any` values, and unhandled `switch` cases. |
| `typed-errors` | A declared failure that a `matchError` call leaves out. |
| `property-testing` | A rule that breaks for an input no example covers. |
| `state-machine-testing` | A transition the model forbids. |
| `mutation-testing` | Tests that run code without checking it. |

Mutation testing runs through the `mutation` script, and in its own GitHub Actions step when `github-actions` is selected, in the same command or an earlier one. It is not part of `check`, and it fails below a mutation score of 60.

## Development

- `bun install` — install repository dependencies.
- `bun run dev` — run the interactive CLI from source.
- `bun run check` — run every local and acceptance check.

## Current usage

1. Build with `bun run build`.
2. Run `node dist/cli.js create --name my-project --preset <level>`, where `<level>` is `minimum`, `low`, `medium`, `high`, or `maximum`. Omit `--preset` to choose individual features interactively.
3. To add capabilities to an existing project, run `node dist/cli.js merge path/to/project --preset minimum` (or omit `--preset` to choose features interactively).
4. Enter the project directory, install dependencies with its selected package manager, and run its `check` script.

### Create a project with Bun

Use `--name` to set the project name explicitly, or omit it to be prompted:

```bash
bun create better-agent-stack --name my-project
bun create better-agent-stack
```

To select a preset directly:

```bash
bun create better-agent-stack --name my-project --preset minimum
```

The package can also be run without installing globally:

```bash
bunx create-better-agent-stack --name my-project --preset minimum
```

The published command is also available through `pnpm dlx create-better-agent-stack create --name my-project --preset minimum` or `pnpm dlx create-better-agent-stack merge path/to/project`.

Use `--no-interactive` with `--preset` or `--features` to run without prompts. The package manager defaults to pnpm; choose Bun with `--package-manager bun`:

```bash
bun create better-agent-stack --name my-project --no-interactive --features oxfmt,oxlint,vitest --package-manager bun
bun create better-agent-stack --name my-app --no-interactive --preset minimum --package-manager bun
```

`--features` accepts a comma-separated list of optional feature IDs from the chooser. Without `--no-interactive`, those features are preselected and the chooser asks about the remaining features. With `--no-interactive`, `none` selects the core TypeScript setup and unlisted optional features stay off. Dependencies are included automatically. `--preset` and `--features` cannot be combined. `--name` accepts lowercase letters, numbers, and hyphens and creates a child directory in the current working directory; positional destination arguments are no longer accepted. Interactive creation prompts for a missing name, while non-interactive creation requires `--name` and either `--preset` or `--features`; invalid or unsupported combinations fail instead of prompting. Feature-selection options also work with `merge`, which continues to take the existing project path as its positional argument.

When `--preset` is omitted, the CLI first lets you choose pnpm or Bun, then asks about each top-level optional feature: formatting, linting, ESLint, Ultracite, unit testing, agent context, GitHub Actions, secret scanning, dependency auditing, mutation testing, and Vite + React. Selecting Vitest reveals property-based testing, selecting Oxlint reveals Anti-slop, selecting Anti-slop reveals Anti-slop Effect, and selecting Vite + React reveals the Babel-based and experimental Oxc-based React Compiler integrations. Choose at most one React Compiler integration. Type `y` to include a feature. TypeScript, Node.js, the selected package manager, and core scripts are always included. Selecting a feature also selects its dependencies; for example, secret scanning includes GitHub Actions and Anti-slop includes Oxlint.

If Ultracite is selected without a linter, the interactive CLI asks which backend to add after the feature questions. Oxlint is the default. Non-interactive `--features ultracite` also resolves Oxlint automatically. If Oxlint or ESLint was already selected, that choice becomes Ultracite's backend without another question. Selecting both generates both configurations. Oxlint and Ultracite use one composed `oxlint.config.ts` file. Anti-slop without Ultracite vendors the plugin under `tools/oxlint/anti-slop/`. If Ultracite and Anti-slop Effect are selected together, the CLI warns that the Effect extension is unsupported and asks for confirmation before continuing.

Every preset generates `.agent-stack/shipping-gates.json`, a cumulative release policy for coding agents. Minimum establishes the build, formatting, linting, type-checking, test, secret-scanning, dependency-audit, narrow-scope, and compute-budget floor. Medium is the default recommendation for production projects. High adds the available property-based and mutation-testing tooling; Maximum records the additional independent-review and high-assurance gates. The generated README directs agents to review this policy before declaring code shippable. The policy is currently declarative: see [ROADMAP.md](ROADMAP.md) for the implementation status and planned enforcement work.

The generated project records and uses the package manager selected during interactive scaffolding. Preset scaffolding currently uses pnpm.

Merge reconciles supported artifacts semantically: package scripts and dependencies by name, JSON configuration by key and array entry, linter imports and extensions, workflow triggers/jobs/steps, and Markdown inside `agent-stack` managed blocks. User-owned values are preserved; incompatible JSON values report the exact key and prevent all writes. A config that cannot be edited safely, or an installed Oxlint too old for `strict-lint`, is also reported and prevents all writes. Repeating the same merge is idempotent.

A merge replaces a `package.json` script only when it is exactly what the CLI generates for the features recorded in `.agent-stack/manifest.json`, so `check` and `lint` also run the added checks. Any other script is yours and stays as it is. For each selected check that `check` does not surely run, or `mutation` for mutation testing, the merge still succeeds and prints a line that names the script and the command to add, for example `Not checked yet: package.json: the kept script "check" does not run Oxlint. Add "pnpm lint" to it.` Pipes, `||`, and tools such as `run-s` are not followed, so a line can also name a check that already runs. A command with an option that the CLI does not know to be harmless also counts as not surely running. So does one that names the source by a path pattern, even `src/**`, or that excludes a path with `!`, because it may leave files out. Use `.` or `src` instead. Repeating the merge prints the same lines until the script runs the check.

To remove a feature by hand, delete its script and its dependency, and take the script out of `check`. For mutation testing, also delete the `mutation` step from `.github/workflows/ci.yml`. Later merges then neither bring the script back nor print a line about it, unless they select the feature again.

A Stryker config that Stryker reads before `stryker.config.mjs`, such as `stryker.config.json`, is reported when `mutation-testing` is merged and prevents all writes.

## Publish to npm

The package is public and publishes as `create-better-agent-stack`. To publish a local version manually:

```bash
bun install --frozen-lockfile
bun run check
npm publish --access public
```

You need to be logged in to npm (`npm login`). Do not commit an npm token.

## Automatic releases

Release Please turns Conventional Commits on `main` into a release pull request. Merging that pull request updates `package.json` and `CHANGELOG.md`, creates the GitHub release and tag, then publishes `create-better-agent-stack` to npm after `bun run check` passes.

Commit prefixes determine the version:

- `fix:` creates a patch release.
- `feat:` creates a minor release.
- `feat!:` or a `BREAKING CHANGE:` footer creates a major release.

Run the one-time setup wizard:

```bash
./scripts/setup-releases.sh
```

It connects the GitHub repository, guides the required Actions permissions, captures the npm token as a hidden value, writes it only to the GitHub secret `NPM_TOKEN`, and verifies release readiness. It never triggers a release itself.

The release workflow is `.github/workflows/release.yml`. A failed verification or publication step blocks the corresponding release stage and can be reproduced locally with `bun run check`.
