# Configurator verification

Run `python3 -I docs/agents/verification/drive.py . evidence.txt` after `bun run build`. The driver uses an 80x24 pseudo-terminal, verifies the locked dependency tree, advances through review, waits for generated install/check completion, and records the screen and command output. It also checks a packed tarball launch when `npm pack` is available.
