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
