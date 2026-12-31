# Configurator verification

Run `python3 -I docs/agents/verification/drive.py . evidence.txt` after `bun run build`. The driver uses an 80x24 pseudo-terminal and draws the first frame onto a character grid, because `tui` positions each word with cursor moves. It checks the locked dependency tree on that frame, advances through review, and passes only when the interactive run itself prints the `Recreate:` line after generation, install and check. It also checks a packed tarball launch. A failed interactive run fails the driver; there is no non-interactive fallback. A pass does not mean the configurator works in every terminal: this driver forces an 80×24 `xterm-256color` PTY, and a real terminal has still drawn a broken screen that the driver did not catch.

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
  -- node dist/cli.js create --name bombadil-project --preset minimum
```

The specification preserves Bombadil's default exit and replacement-character properties and adds an invariant that every captured screen has exactly one tree cursor marker. Traces are evidence and should be retained under `evidence/`.
