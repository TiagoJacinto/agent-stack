#!/usr/bin/env bash
# Network-dependent: pack the CLI and install it with npm --engine-strict.
# Kept out of `bun run check` so the local suite stays offline-friendly.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cleanup=0
if [[ "${1:-}" == "" ]]; then
  workdir="$(mktemp -d -t agent-stack-packed-install-XXXXXX)"
  cleanup=1
else
  workdir="$(mkdir -p "$1" && cd "$1" && pwd)"
fi

cleanup_workdir() {
  if [[ $cleanup -eq 1 ]]; then
    rm -rf "$workdir"
  fi
}
trap cleanup_workdir EXIT

node_version="$(node -v)"
if [[ "$node_version" != v24.* ]]; then
  echo "packed CLI install check must run on Node 24 (found $node_version)" >&2
  exit 1
fi

cd "$root"
bun run build
tarball="$(npm pack --silent --pack-destination "$workdir")"
empty="$workdir/empty"
mkdir -p "$empty"
cd "$empty"
npm init -y >/dev/null
set +e
npm install --engine-strict "$workdir/$tarball" >"$workdir/install.out" 2>"$workdir/install.err"
status=$?
set -e
cat "$workdir/install.out"
cat "$workdir/install.err" >&2
if [[ $status -ne 0 ]]; then
  echo "packed CLI npm install --engine-strict failed with exit $status" >&2
  exit "$status"
fi
if grep -E 'EBADENGINE|Unsupported engine' "$workdir/install.out" "$workdir/install.err" >/dev/null; then
  echo "packed CLI npm install printed an engine warning" >&2
  exit 1
fi
node node_modules/create-better-agent-stack/dist/cli.js --version
node node_modules/create-better-agent-stack/dist/cli.js create --name flag-project --preset minimum --no-interactive --package-manager bun

python3 - "$empty" <<'PY'
import fcntl, os, pty, select, signal, struct, termios, time, sys
cwd = sys.argv[1]
cli = os.path.join(cwd, "node_modules/create-better-agent-stack/dist/cli.js")
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.environ["TERM"] = "xterm-256color"
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("bun", ["bun", cli, "create", "--name", "ui-project"])
out = b""
deadline = time.time() + 12
while time.time() < deadline and b"Create better agent stack" not in out:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
opened = b"Create better agent stack" in out
try:
    os.write(fd, b"\x03")
except OSError:
    pass
time.sleep(0.2)
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
if not opened:
    sys.stderr.write(out.decode(errors="replace"))
    raise SystemExit("Bun interactive create did not open after npm --engine-strict install")
print("Bun interactive create opened after npm --engine-strict install")
PY

prefix="$workdir/global"
mkdir -p "$prefix" "$workdir/global-cwd"
npm install -g --engine-strict --prefix "$prefix" "$workdir/$tarball" >"$workdir/global-install.out" 2>"$workdir/global-install.err"
if grep -E 'EBADENGINE|Unsupported engine' "$workdir/global-install.out" "$workdir/global-install.err" >/dev/null; then
  echo "global packed CLI npm install printed an engine warning" >&2
  exit 1
fi
python3 - "$workdir/global-cwd" "$prefix/bin/create-better-agent-stack" <<'PY'
import fcntl, os, pty, select, signal, struct, termios, time, sys
cwd, cli = sys.argv[1], sys.argv[2]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.environ["TERM"] = "xterm-256color"
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("bun", ["bun", cli, "create", "--name", "global-ui"])
out = b""
deadline = time.time() + 12
while time.time() < deadline and b"Create better agent stack" not in out:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
opened = b"Create better agent stack" in out
try:
    os.write(fd, b"\x03")
except OSError:
    pass
time.sleep(0.2)
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
if not opened:
    sys.stderr.write(out.decode(errors="replace"))
    raise SystemExit("Bun interactive create did not open after global npm --engine-strict install")
print("Bun interactive create opened after global npm --engine-strict install")
PY

react18="$workdir/react18"
mkdir -p "$react18"
cd "$react18"
npm init -y >/dev/null
npm install --engine-strict react@18.3.1 "$workdir/$tarball" >"$workdir/react18-install.out" 2>"$workdir/react18-install.err"
python3 - "$react18" <<'PY'
import fcntl, os, pty, select, signal, struct, termios, time, sys
cwd = sys.argv[1]
cli = os.path.join(cwd, "node_modules/create-better-agent-stack/dist/cli.js")
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.environ["TERM"] = "xterm-256color"
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("bun", ["bun", cli, "create", "--name", "react18-ui"])
out = b""
deadline = time.time() + 12
while time.time() < deadline and b"Create better agent stack" not in out:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
opened = b"Create better agent stack" in out
try:
    os.write(fd, b"\x03")
except OSError:
    pass
time.sleep(0.2)
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
if not opened:
    sys.stderr.write(out.decode(errors="replace"))
    raise SystemExit("Bun interactive create did not open in a React 18 project")
print("Bun interactive create opened in a React 18 project")
PY

echo "packed CLI installed on Node $node_version with npm --engine-strict"
