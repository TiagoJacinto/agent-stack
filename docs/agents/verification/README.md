# Configurator verification

Run `python3 -I docs/agents/verification/drive.py . evidence.txt` after `bun run build`. Also run `python3 -I docs/agents/verification/screen_check.py . evidence/screen.txt` for the screen requirements and `python3 -I docs/agents/verification/preset_check.py . evidence/presets.txt --serial` for combinable presets. The driver uses an 80x24 pseudo-terminal on Bun and records open/close, scroll, toggle, locked rows, resize, review, create, install, and check. It also launches a packed tarball with `bun create`. A failed interactive run fails the driver; there is no non-interactive fallback. A pass does not mean the configurator works in every terminal, on macOS or Windows, or with a screen reader.

## Bombadil terminal property test

Install Bombadil 0.9.0, build the CLI, then run a bounded campaign from the repository root.

```sh
bun install
bun run build
bombadil terminal fuzz \
  --specification docs/agents/verification/configurator.bombadil.ts \
  --columns 80 --rows 24 \
  --time-limit-run 10s --time-limit-fuzz 30s \
  --output-path evidence/bombadil-configurator \
  -- bun dist/cli.js create --name bombadil-project --preset minimum
```

The specification preserves Bombadil's default exit and replacement-character properties and adds an invariant that every captured screen has exactly one tree cursor marker. Traces are evidence and should be retained under `evidence/`.

## Baseline and regression coverage

The screen checks were run against `9279d78` at 80x24 and 181x49. The stray-code check passes there because those terminal sequences did not occur in tmux. The 181x49 lock check passes because that version already showed a lock and its dependent. The original failure check passed there because it accepted a progress screen. It now requires an actual installation failure, and separate installation and check failure checks require the correct failed stage and an exit. The hidden-row check verifies both indicators while scrolling and confirms there are no blank rows. All 33 rows fit at 181x49, so it resizes that terminal to 181x24 to exercise overflow, then restores 181x49. The stray-code check now includes navigation, resize, and colored failure output. Terminal restoration is checked after Ctrl+C on Main, Review, progress, and failure. Repeated focus changes check that the settings rows and cursor remain visible. Long names and pasted control codes exercise the input field, including its cursor after Review. Failure checks cover resizing the scrollback, long headings, emoji, CJK text, and tabs. Long ASCII and CJK folder paths are checked in the notice and Review layouts, including Medium details, a capped notice, and scrolling details with PgUp/PgDn. The new checks also exercise preserved choices, complete origin reporting, cursor recovery, rating help, cancellation, and creating from the screen. `screen_check.py` puts a temporary fake package manager first on PATH only for those controlled success and failure cases. It does not install a tool on the machine.
