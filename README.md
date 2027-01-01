# create-agent-stack

`create-agent-stack` progressively scaffolds verified, agent-ready TypeScript projects.
People choose how strict a project is (pick one of None, Minimum, Low, Medium, High, or Maximum) and what it contains (pick any of the Include presets), plus individual feature selection.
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
- `bun run check` — run every local and acceptance check. `pnpm` must already be on PATH.
- `bun run test:packed-install` — pack the CLI and install it with `npm install --engine-strict`. This check uses the network and is not part of `bun run check`.

## Current usage

1. Build with `bun run build`.
2. Run `bun dist/cli.js create --name my-project --preset <list>`, where `<list>` is at most one strictness level (`minimum`, `low`, `medium`, `high`, `maximum`) plus any Include presets (`web-app`, `control-plane`, `ui-kit`, `browser-tests`), comma-separated. Interactive create and merge commands open a one-screen OpenTUI + React configurator with a dependency-aware checkbox tree, details pane, presets, ratings, package-manager selection, and a final review. Flag-only commands still run on Node.
3. To add capabilities to an existing project, run `bun dist/cli.js merge path/to/project` for the one-screen configurator, or `node dist/cli.js merge path/to/project --preset minimum` for flag-only use. Omitting `--preset` selects individual features. Interactive merge can omit the path and set the directory on the same screen. Merge uses `--package-manager` when it is passed; otherwise it keeps the manager from `.agent-stack/manifest.json`, then `package.json`, then a single `bun.lock`, `bun.lockb`, or `pnpm-lock.yaml`. If both a Bun lockfile and `pnpm-lock.yaml` are present, that evidence is ambiguous: auto merge stops before writing and asks for `--package-manager` or an on-screen choice. Merge does not switch a project's package manager: a different `--package-manager` or on-screen choice stops before writing and names the manager and the file that records it. While merge is detecting the manager, the configurator shows `auto` and does not claim pnpm. After detection it shows `auto (bun)` or `auto (pnpm)` when one manager is recorded, `auto (pnpm)` when nothing is recorded, or `choose pnpm or bun` when both lockfiles are present.
4. The command installs dependencies, runs the generated project's `check`, and prints a `Recreate:` command. Non-TTY execution never prompts. Use `--no-interactive` with `--preset`, `--features`, or ratings. The default package manager is pnpm and must already be on PATH. If pnpm is missing, the generated project is kept, the command prints how to install pnpm 10.11.0 and finish with `pnpm install` and `pnpm check`, and it exits 1. A failed install or check also keeps the project and prints the remaining path and retry commands.

The interactive configurator needs Bun 1.3.14 or later and a terminal. Flag-only commands run on Node 24 or later. The published package bundles OpenTUI and React so `npm install --engine-strict` succeeds on Node 24 and Bun can still open the interactive screen after a local or global install. The tarball also includes the packing machine's OpenTUI binary; other platforms install the matching optional native package. An 80×24 pseudo-terminal check covers open/close, scroll, toggle, locked rows, resize, create, install, and check. If the screen looks wrong, press Esc or Ctrl+C and rerun with `--no-interactive` plus `--preset` or `--features`.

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

`--features` accepts a comma-separated list of optional feature IDs from the chooser. `--name` plus `--features` is a complete flag set and never opens the chooser. `--features` without `--name` preselects those features on the one-screen UI. With `--no-interactive`, `none` selects only the core TypeScript setup and unlisted optional features stay off; accepted rating suggestions are added to it. Dependencies are included automatically. `--preset`, `--features`, ratings, and `--without` combine: the result is everything they ask for, plus dependencies. `--without` can drop a feature that a preset selected and still records the preset. `--name` accepts lowercase letters, numbers, and hyphens and creates a child directory in the current working directory; positional destination arguments are no longer accepted. Interactive creation prompts for a missing name, while non-interactive creation requires `--name` and at least one of `--preset`, `--features` or a rating; invalid or unsupported combinations fail instead of prompting. Feature-selection options also work with `merge`, which continues to take the existing project path as its positional argument.

Rating flags work with `create` and `merge`, with or without `--no-interactive`, and combine with `--features`:

- `--danger`, `--complexity`, `--vagueness`, `--exposure`: rate the project (see [Project ratings](#project-ratings)).
- `--without <list>`: decline suggestions, comma-separated. Instruction names take spaces or hyphens.

When `--preset` is omitted, the OpenTUI screen starts with Strictness, Include, ratings, and the dependency tree. Choose one strictness level and any Include presets, then review before creating. Required rows are locked and show why they are locked. Left and right close or open a branch, Space toggles optional rows, dependencies update live, and PgUp/PgDn scroll the details pane when its text does not fit. The same screen contains the project name, package manager, preset, and separate ratings. Enter opens a review of the exact resolved setup before generation. TypeScript, Node.js, the selected package manager, and core scripts are always included. Selecting a feature also selects its dependencies.

Strictness levels add checks. Minimum is unchanged. Low adds `strict-types`. Medium adds `strict-lint`. High adds `typed-errors`, `property-testing`, and `mutation-testing`. Maximum adds `state-machine-testing`.

Include presets add what the project contains: `web-app` (`vite-react`), `control-plane` (`control-plane-template`, its six pages, and `vite-react`), `ui-kit` (`shadcn-ui`, `radix-ui`, `tailwind`, `vite-react`), and `browser-tests` (`playwright`, `testing-library`, `axe-checks`). Example: `--preset medium,control-plane`.

The control-plane pages are `control-plane-overview` (Overview), `control-plane-health` (Health), `control-plane-configuration` (Configuration), `control-plane-operations` (Operations), `control-plane-diagnostics` (Diagnostics), and `control-plane-self-test` (Self-test), each scoped to `control-plane-template` and depending on it. UI foundations are `tailwind` (Tailwind), `radix-ui` (Radix UI, depends on `tailwind`), and `shadcn-ui` (shadcn/ui, depends on `radix-ui`). Verification tools are `playwright` (Playwright), `testing-library` (Testing Library), and `axe-checks` (axe accessibility checks, depends on `testing-library`). Tailwind, Radix UI, and shadcn/ui are composable with no incompatibilities between them; the only capability incompatibilities are the existing mutually exclusive React Compiler choice group and the Ultracite with Anti-slop Effect warning.

If Ultracite is selected without a linter, the interactive CLI asks which backend to add after the feature questions. Oxlint is the default. Non-interactive `--features ultracite` also resolves Oxlint automatically. If Oxlint or ESLint was already selected, that choice becomes Ultracite's backend without another question. Selecting both generates both configurations. Oxlint and Ultracite use one composed `oxlint.config.ts` file. Anti-slop without Ultracite vendors the plugin under `tools/oxlint/anti-slop/`. If Ultracite and Anti-slop Effect are selected together, the CLI warns that the Effect extension is unsupported and asks for confirmation before continuing.

Every strictness level generates `.agent-stack/shipping-gates.json`, a cumulative release policy for coding agents, including when that level is combined with Include presets. Minimum establishes the build, formatting, linting, type-checking, test, secret-scanning, dependency-audit, narrow-scope, and compute-budget floor. Medium is the default recommendation for production projects. High adds the available property-based and mutation-testing tooling; Maximum records the additional independent-review and high-assurance gates. The generated README directs agents to review this policy before declaring code shippable. The policy is currently declarative: see [ROADMAP.md](ROADMAP.md) for the implementation status and planned enforcement work.

The generated project records and uses the package manager selected during interactive scaffolding. Preset scaffolding currently uses pnpm.

Merge reconciles supported artifacts semantically: package scripts and dependencies by name, JSON configuration by key and array entry, linter imports and extensions, workflow triggers/jobs/steps, and Markdown inside `agent-stack` managed blocks. User-owned values are preserved; incompatible JSON values report the exact key and prevent all writes. A config that cannot be edited safely, or an installed Oxlint too old for `strict-lint`, is also reported and prevents all writes. Repeating the same merge is idempotent.

The manifest uses schema version 2. Its `selection` records requested and resolved features, omitted features, and dependency reasons. Each successful create or merge adds a complete `resolutionHistory` snapshot with an ISO timestamp, operation, and the same resolution fields. Consecutive identical snapshots are stored once, and history retains only the newest 20 entries. Failed resolutions and conflicted merges do not add snapshots. The first successful merge of a schema version 1 manifest writes the migrated version 2 manifest and its command inventory.

A merge replaces a `package.json` script only when it is exactly what the CLI generates for the features recorded in `.agent-stack/manifest.json`, so `check` and `lint` also run the added checks. Any other script is yours and stays as it is. For each selected check that `check` does not surely run, or `mutation` for mutation testing, the merge still succeeds and prints a line that names the script and the command to add, for example `Not checked yet: package.json: the kept script "check" does not run Oxlint. Add "pnpm lint" to it.` Pipes, `||`, and tools such as `run-s` are not followed, so a line can also name a check that already runs. A command with an option that the CLI does not know to be harmless also counts as not surely running. So does one that names the source by a path pattern, even `src/**`, or that excludes a path with `!`, because it may leave files out. Use `.` or `src` instead. Repeating the merge prints the same lines until the script runs the check.

To remove a feature by hand, delete its script and its dependency, and take the script out of `check`. For mutation testing, also delete the `mutation` step from `.github/workflows/ci.yml`. Later merges then neither bring the script back nor print a line about it, unless they select the feature again. To record the removal, also delete the feature, and any feature that needs it, from `features` and `selection.requested` in `.agent-stack/manifest.json`. For example, for `oxlint` also delete `strict-lint`.

A Stryker config that Stryker reads before `stryker.config.mjs`, such as `stryker.config.json`, is reported when `mutation-testing` is merged and prevents all writes.

## Project ratings

Rate a project to get suggested checks. Each rating is separate, and they are never combined into one value. Give a number from 0 to 10, or `none` (0), `low` (2.5), `medium` (5), `high` (7.5) or `max` (10).

- **Danger:** how bad a subtle mistake is.
- **Complexity:** how difficult the work is once its scope is clear.
- **Vagueness:** how much is still undecided.
- **Exposure:** who can send the project input, from only you (`none`) to a public target handling money, credentials or personal data (`max`).

| Rating | From 3.75 (medium) | From 6.25 (high) adds |
| --- | --- | --- |
| danger | `strict-types`, `strict-lint`, `typed-errors` | `mutation-testing`, independent review |
| complexity | `property-testing` | `state-machine-testing` |
| vagueness | example scenarios | human checkpoint |
| exposure | `gitleaks`, `dependency-audit` | hostile-input tests |

The cut-offs are starting policy, not calibrated predictions.

```bash
bunx create-better-agent-stack --name my-project --no-interactive --danger high --exposure 5 --without mutation-testing
```

- **Instructions are not enforced.** Independent review, example scenarios, human checkpoint and hostile-input tests are paragraphs in the generated `AGENTS.md` (accepting one includes `agent-context`). No check verifies them.
- **Declining:** answer `n` at the `[Y/n]` question, or use `--without`. Dependencies of the features you keep are still included.
- **A low rating waives nothing:** ratings only add suggestions; they never remove a check.
- **Merging:** a new rating replaces that rating's earlier value and suggestions, and the others stay, with their accepted instructions. A merge updates the rating sections of `README.md` and `AGENTS.md`. It can rewrite everything between the `<!-- agent-stack:start -->` and `<!-- agent-stack:end -->` markers, so edits there are lost. Text you write outside the markers is kept. `create` writes its rating sections without markers: a merge replaces such a section only while it is unedited. Once you edit it, it stays as it is and is no longer updated, so it can disagree with the new ratings.

The given ratings and each suggestion are recorded in `.agent-stack/manifest.json` and the generated `README.md`. The record shows what the CLI set up, not edits made by hand. After [removing a feature by hand](#current-usage), delete it from `features` and `selection.requested` in the manifest too, and the next merge records its suggestion as declined, unless that merge gives the same rating again without `--without`, which adds the feature back.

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

It connects the GitHub repository, guides the required Actions permissions and the npm trusted publisher, and verifies release readiness. It never triggers a release itself.

Publishing uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), so the repository holds no npm token. If a release's publish step fails, fix the cause and run the workflow by hand with `gh workflow run release.yml`.

The release workflow is `.github/workflows/release.yml`. A failed verification or publication step blocks the corresponding release stage and can be reproduced locally with `bun run check`.
