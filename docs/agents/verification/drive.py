"""Drive the built CLI in an 80x24 PTY and record evidence.
Usage: python3 -I drive.py <repo> <evidence-file>
"""
import fcntl, os, pty, re, select, shutil, signal, struct, subprocess, sys, tempfile, termios, time

repo, evidence = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
cli = os.path.join(repo, "dist/cli.js")
work = tempfile.mkdtemp(prefix="agent-stack-verification-")
help_run = subprocess.run(["node", cli, "--help"], capture_output=True, text=True, timeout=30)

pid, fd = pty.fork()
if pid == 0:
    os.chdir(work)
    os.environ["TERM"] = "xterm-256color"
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("node", ["node", cli, "create", "--name", "probe"])
def drain(duration):
    data = b""
    end = time.time() + duration
    while time.time() < end:
        if not select.select([fd], [], [], 0.05)[0]:
            continue
        try:
            data += os.read(fd, 16384)
        except OSError:
            break
    return data

def render(data, rows=24, cols=80):
    """Paint escape-coded terminal output onto a character grid, as a terminal would show it."""
    grid = [[" "] * cols for _ in range(rows)]
    row = col = 0
    text = data.decode(errors="replace")
    for token in re.split(r"(\x1b\[[0-9;?<>=]*[A-Za-z])", text):
        match = re.fullmatch(r"\x1b\[([0-9;?<>=]*)([A-Za-z])", token)
        if match:
            params, final = match.group(1).lstrip("?<>="), match.group(2)
            numbers = [int(part) if part.isdigit() else 1 for part in params.split(";")] if params else []
            if final == "H":
                row, col = (numbers + [1, 1])[0] - 1, (numbers + [1, 1])[1] - 1
            elif final == "J" and params in ("", "0", "2"):
                grid = [[" "] * cols for _ in range(rows)]
            elif final == "K":
                grid[row] = [" "] * cols
            continue
        for char in token:
            if char == "\r":
                col = 0
            elif char == "\n":
                row = min(row + 1, rows - 1)
            elif char.isprintable() and 0 <= row < rows and 0 <= col < cols:
                grid[row][col] = char
                col += 1
    return "\n".join("".join(line).rstrip() for line in grid)


out = b""
deadline = time.time() + 8.0
while time.time() < deadline and b"Formatting" not in out:
    out += drain(0.25)
initial_screen = render(out)
for delay in (1.0, 1.0, 1.5, 3.0):
    os.write(fd, b"\r")
    out += drain(delay)
end = time.time() + 120
while time.time() < end:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            out += os.read(fd, 4096)
        except OSError:
            break
    if b"Recreate:" in out or b"Generated project verification failed" in out:
        break
try:
    os.kill(pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(pid, 0)
except ChildProcessError:
    pass
project = os.path.join(work, "probe")
screen = re.sub(r"\x1b\[[0-9;?<>=]*[A-Za-z]", "", out.decode(errors="replace"))
checks = {
    "--help exits 0": help_run.returncode == 0,
    "one screen shows locked tree": all(label in initial_screen for label in ("TypeScript + Node", "[locked]", "Formatting")),
    "project was created in the PTY": os.path.isfile(os.path.join(project, "package.json")),
    "recreate command printed": "Recreate:" in screen,
}
packed = subprocess.run(["npm", "pack", "--silent"], cwd=repo, capture_output=True, text=True, timeout=120)
checks["packed tarball launches help"] = packed.returncode == 0
if packed.returncode == 0:
    tarball = packed.stdout.strip().splitlines()[-1]
    packed_dir = tempfile.mkdtemp(prefix="agent-stack-tarball-")
    subprocess.run(["tar", "-xzf", os.path.join(repo, tarball), "-C", packed_dir], check=True)
    subprocess.run(["npm", "install", "--omit=dev", "--legacy-peer-deps", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=os.path.join(packed_dir, "package"), capture_output=True, timeout=120)
    packed_help = subprocess.run(["node", os.path.join(packed_dir, "package", "dist", "cli.js"), "--help"], capture_output=True, text=True, timeout=30)
    checks["packed tarball launches help"] = packed_help.returncode == 0
    shutil.rmtree(packed_dir, ignore_errors=True)
    try: os.unlink(os.path.join(repo, tarball))
    except OSError: pass
report = "".join(f"{'PASS' if ok else 'FAIL'} {name}\n" for name, ok in checks.items())
with open(evidence, "w") as handle:
    handle.write(report + "\n--- screen ---\n" + screen)
shutil.rmtree(work, ignore_errors=True)
print(report, end="")
sys.exit(0 if all(checks.values()) else 1)
