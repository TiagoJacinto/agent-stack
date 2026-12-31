# Configurator verification

Run `python3 -I docs/agents/verification/drive.py . evidence.txt` after `bun run build`. The driver uses an 80x24 pseudo-terminal, verifies the locked dependency tree, advances through review, waits for generated install/check completion, and records the screen and command output. It also checks a packed tarball launch when `npm pack` is available.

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
