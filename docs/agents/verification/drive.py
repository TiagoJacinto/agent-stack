"""Drive the built CLI in an 80x24 PTY and record evidence.
Usage: python3 -I drive.py <repo> <evidence-file>
"""
import fcntl, os, pty, re, select, shutil, signal, struct, subprocess, sys, tempfile, termios, time

repo, evidence = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
cli = os.path.join(repo, "dist/cli.js")
work = tempfile.mkdtemp(prefix="agent-stack-verification-")
help_run = subprocess.run(["node", cli, "--help"], capture_output=True, text=True, timeout=30)
version_run = subprocess.run(["node", cli, "--version"], capture_output=True, text=True, timeout=30)


def set_size(fd, rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


pid, fd = pty.fork()
if pid == 0:
    os.chdir(work)
    os.environ["TERM"] = "xterm-256color"
    set_size(0, 24, 80)
    os.execvp("bun", ["bun", cli, "create", "--name", "probe"])


def drain(duration):
    data = b""
    end = time.time() + duration
    while time.time() < end:
        if not select.select([fd], [], [], 0.05)[0]:
            continue
        try:
            chunk = os.read(fd, 16384)
        except OSError:
            break
        if not chunk:
            break
        data += chunk
    return data


def render(data, rows=24, cols=80):
    """Paint escape-coded terminal output onto a character grid."""
    grid = [[" "] * cols for _ in range(rows)]
    row = col = 0
    text = data.decode(errors="replace")
    tokens = re.split(
        r"(\x1b\[[0-9;?<>=]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9])",
        text,
    )
    for token in tokens:
        match = re.fullmatch(r"\x1b\[([0-9;?<>=]*)([A-Za-z])", token)
        if match:
            params, final = match.group(1).lstrip("?<>="), match.group(2)
            numbers = [int(part) if part.isdigit() else 0 for part in params.split(";")] if params else []
            if final == "H":
                row = (numbers[0] if numbers else 1) - 1
                col = (numbers[1] if len(numbers) > 1 else 1) - 1
            elif final in ("J",):
                grid = [[" "] * cols for _ in range(rows)]
            elif final == "K" and 0 <= row < rows:
                for index in range(max(col, 0), cols):
                    grid[row][index] = " "
            continue
        if token.startswith("\x1b"):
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


def send(data, wait=0.35):
    os.write(fd, data)
    return drain(wait)


out = b""
deadline = time.time() + 8.0
while time.time() < deadline and b"Formatting" not in out:
    out += drain(0.25)
initial_screen = render(out)

# Move to Linting, close and open the branch, then toggle Formatting.
out += send(b"\x1b[B" * 3)
closed = send(b"\x1b[D")
out += closed
closed_screen = render(out)
out += send(b"\x1b[C")
opened_screen = render(out)
out += send(b"\x1b[A")  # Formatting
out += send(b" ")
toggled_screen = render(out)

# Live dependencies: selecting Secret scanning locks GitHub Actions.
out += send(b"\x1b[B" * 15, 0.6)
out += send(b" ")
live_screen = render(out)

# Scroll down through the tree.
out += send(b"\x1b[B" * 18, 0.8)
scrolled_screen = render(out)

# Resize, then return to 80x24.
set_size(fd, 30, 100)
os.kill(pid, signal.SIGWINCH)
out += drain(0.6)
resized_screen = render(out, 30, 100)
set_size(fd, 24, 80)
os.kill(pid, signal.SIGWINCH)
out += drain(0.6)
back_screen = render(out)

# Review and create. Toggle left GitHub-related rows unselected; create with Formatting.
out += send(b"\r", 0.6)
review_screen = render(out)
out += send(b"\r", 1.0)

end = time.time() + 180
while time.time() < end:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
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
    "--help exits 0": help_run.returncode == 0 and "OpenTUI" in help_run.stdout,
    "--version exits 0": version_run.returncode == 0 and version_run.stdout.strip() != "",
    "one screen shows locked tree": all(
        label in initial_screen for label in ("TypeScript + Node", "[locked", "Formatting", "Details")
    ),
    "left closes a branch": "Anti-slop" not in closed_screen and "Linting" in closed_screen,
    "right opens a branch": "Anti-slop" in opened_screen,
    "space toggles a row": "[x] Formatting" in toggled_screen or "Selected: 1" in toggled_screen,
    "dependencies update live": "[x] GitHub Actions" in live_screen and "[locked" in live_screen,
    "tree scrolls": "Overview" in scrolled_screen or "Vite + React" in scrolled_screen,
    "resize keeps the tree": "Features" in resized_screen and "100x30" in resized_screen,
    "resize back to 80x24": "80x24" in back_screen and "Features" in back_screen,
    "review appears before create": "Review and create" in review_screen,
    "project was created in the PTY": os.path.isfile(os.path.join(project, "package.json")),
    "recreate command printed": "Recreate:" in screen and "--no-interactive" in screen,
}

# Complete flags in a TTY must not open the configurator.
flag_work = tempfile.mkdtemp(prefix="agent-stack-flags-")
flag_run = subprocess.run(
    ["node", cli, "create", "--name", "flag-project", "--preset", "minimum", "--package-manager", "bun"],
    cwd=flag_work,
    capture_output=True,
    text=True,
    timeout=180,
)
# The check above is not a TTY. Drive the same flags through a PTY.
flag_pid, flag_fd = pty.fork()
if flag_pid == 0:
    os.chdir(flag_work)
    os.environ["TERM"] = "xterm-256color"
    set_size(0, 24, 80)
    os.execvp("node", ["node", cli, "create", "--name", "tty-flags", "--preset", "minimum", "--package-manager", "bun"])
flag_out = b""
flag_deadline = time.time() + 180
while time.time() < flag_deadline:
    if select.select([flag_fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(flag_fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        flag_out += chunk
    waited = os.waitpid(flag_pid, os.WNOHANG)
    if waited[0] == flag_pid:
        break
flag_text = flag_out.decode(errors="replace")
checks["complete flags in a TTY skip the UI"] = (
    flag_run.returncode == 0
    and "Create better agent stack" not in flag_text
    and os.path.isfile(os.path.join(flag_work, "tty-flags", "package.json"))
)
try:
    os.kill(flag_pid, signal.SIGTERM)
except ProcessLookupError:
    pass
shutil.rmtree(flag_work, ignore_errors=True)

# Conflicting compiler flags must fail before the UI and leave the terminal usable.
conflict = subprocess.run(
    ["node", cli, "create", "--name", "conflict", "--features", "react-compiler-babel,react-compiler-oxc"],
    cwd=work,
    capture_output=True,
    text=True,
    timeout=15,
)
checks["conflicting compiler flags fail before the UI"] = (
    conflict.returncode != 0 and "mutually exclusive" in (conflict.stderr + conflict.stdout)
)
conflict_pid, conflict_fd = pty.fork()
if conflict_pid == 0:
    os.chdir(work)
    os.environ["TERM"] = "xterm-256color"
    set_size(0, 24, 80)
    os.execvp(
        "node",
        ["node", cli, "create", "--name", "conflict-tty", "--features", "react-compiler-babel,react-compiler-oxc"],
    )
conflict_out = b""
conflict_deadline = time.time() + 10
conflict_exited = False
while time.time() < conflict_deadline:
    if select.select([conflict_fd], [], [], 0.2)[0]:
        try:
            chunk = os.read(conflict_fd, 4096)
        except OSError:
            chunk = b""
        if not chunk:
            break
        conflict_out += chunk
    waited = os.waitpid(conflict_pid, os.WNOHANG)
    if waited[0] == conflict_pid:
        conflict_exited = True
        break
if not conflict_exited:
    wait_deadline = time.time() + 5
    while time.time() < wait_deadline:
        try:
            waited = os.waitpid(conflict_pid, os.WNOHANG)
        except ChildProcessError:
            conflict_exited = True
            break
        if waited[0] == conflict_pid:
            conflict_exited = True
            break
        time.sleep(0.1)
    if not conflict_exited:
        try:
            os.kill(conflict_pid, signal.SIGTERM)
        except ProcessLookupError:
            conflict_exited = True
conflict_text = conflict_out.decode(errors="replace")
checks["conflicting compiler flags in a TTY exit without hanging"] = (
    conflict_exited
    and "Create better agent stack" not in conflict_text
    and "mutually exclusive" in conflict_text
)
try:
    os.kill(conflict_pid, signal.SIGTERM)
except ProcessLookupError:
    pass

# Typing a merge directory must not close the screen.
merge_work = tempfile.mkdtemp(prefix="agent-stack-merge-type-")
created_merge = subprocess.run(
    ["bun", cli, "create", "--name", "proj", "--preset", "minimum", "--package-manager", "bun"],
    cwd=merge_work,
    capture_output=True,
    text=True,
    timeout=180,
)
merge_pid, merge_fd = pty.fork()
if merge_pid == 0:
    os.chdir(merge_work)
    os.environ["TERM"] = "xterm-256color"
    set_size(0, 24, 80)
    os.execvp("bun", ["bun", cli, "merge"])
merge_out = b""
merge_deadline = time.time() + 8
while time.time() < merge_deadline and b"Merge agent stack" not in merge_out:
    if select.select([merge_fd], [], [], 0.2)[0]:
        try:
            merge_out += os.read(merge_fd, 4096)
        except OSError:
            break
os.write(merge_fd, b"\t\x7fproj")
time.sleep(0.6)
try:
    merge_alive = os.waitpid(merge_pid, os.WNOHANG)[0] == 0
except ChildProcessError:
    merge_alive = False
if select.select([merge_fd], [], [], 0.3)[0]:
    try:
        merge_out += os.read(merge_fd, 16384)
    except OSError:
        pass
merge_screen = render(merge_out)
checks["typing a relative merge directory keeps the screen open"] = (
    created_merge.returncode == 0
    and merge_alive
    and "Merge agent stack" in merge_screen
    and "proj" in merge_screen
    and "auto (detected from project)" in merge_screen
    and "[x] pnpm" not in merge_screen
    and "typescript-node-pnpm" not in merge_screen
)
try:
    os.write(merge_fd, b"\x03")
except OSError:
    pass
try:
    os.kill(merge_pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(merge_pid, 0)
except ChildProcessError:
    pass

abs_pid, abs_fd = pty.fork()
if abs_pid == 0:
    os.chdir(merge_work)
    os.environ["TERM"] = "xterm-256color"
    set_size(0, 24, 80)
    os.execvp("bun", ["bun", cli, "merge"])
abs_out = b""
abs_deadline = time.time() + 8
while time.time() < abs_deadline and b"Merge agent stack" not in abs_out:
    if select.select([abs_fd], [], [], 0.2)[0]:
        try:
            abs_out += os.read(abs_fd, 4096)
        except OSError:
            break
os.write(abs_fd, b"\t\x7f" + os.path.join(merge_work, "proj").encode())
time.sleep(0.6)
try:
    abs_alive = os.waitpid(abs_pid, os.WNOHANG)[0] == 0
except ChildProcessError:
    abs_alive = False
if select.select([abs_fd], [], [], 0.3)[0]:
    try:
        abs_out += os.read(abs_fd, 16384)
    except OSError:
        pass
abs_screen = render(abs_out)
checks["typing an absolute merge directory keeps the screen open"] = (
    abs_alive and "Merge agent stack" in abs_screen
)
try:
    os.write(abs_fd, b"\x03")
except OSError:
    pass
try:
    os.kill(abs_pid, signal.SIGTERM)
except ProcessLookupError:
    pass
try:
    os.waitpid(abs_pid, 0)
except ChildProcessError:
    pass
shutil.rmtree(merge_work, ignore_errors=True)

# Packed tarball launch the way bun create does.
packed = subprocess.run(["npm", "pack", "--silent"], cwd=repo, capture_output=True, text=True, timeout=120)
checks["packed tarball packs"] = packed.returncode == 0
if packed.returncode == 0:
    tarball = packed.stdout.strip().splitlines()[-1]
    packed_dir = tempfile.mkdtemp(prefix="agent-stack-tarball-")
    # bun create <npm template> runs bunx create-<template>. Install the packed
    # tarball the same way, then launch that binary.
    install = subprocess.run(
        ["bun", "add", os.path.join(repo, tarball)],
        cwd=packed_dir,
        capture_output=True,
        text=True,
        timeout=120,
    )
    packed_cli_help = subprocess.run(
        ["bunx", "create-better-agent-stack", "--help"],
        cwd=packed_dir,
        capture_output=True,
        text=True,
        timeout=30,
    )
    packed_create = subprocess.run(
        [
            "bunx",
            "create-better-agent-stack",
            "--name",
            "packed-create",
            "--no-interactive",
            "--preset",
            "minimum",
            "--package-manager",
            "bun",
        ],
        cwd=packed_dir,
        capture_output=True,
        text=True,
        timeout=180,
    )
    checks["packed tarball launches help"] = install.returncode == 0 and packed_cli_help.returncode == 0
    checks["bun create from packed tarball"] = (
        packed_create.returncode == 0
        and os.path.isfile(os.path.join(packed_dir, "packed-create", "package.json"))
    )
    if packed_create.returncode != 0:
        with open(evidence + ".packed-create.log", "w") as handle:
            handle.write(packed_create.stdout + "\n" + packed_create.stderr)
    shutil.rmtree(packed_dir, ignore_errors=True)
    try:
        os.unlink(os.path.join(repo, tarball))
    except OSError:
        pass

report = "".join(f"{'PASS' if ok else 'FAIL'} {name}\n" for name, ok in checks.items())
os.makedirs(os.path.dirname(evidence) or ".", exist_ok=True)
with open(evidence, "w") as handle:
    handle.write(report + "\n--- initial ---\n" + initial_screen)
    handle.write("\n--- closed ---\n" + closed_screen)
    handle.write("\n--- opened ---\n" + opened_screen)
    handle.write("\n--- toggled ---\n" + toggled_screen)
    handle.write("\n--- live ---\n" + live_screen)
    handle.write("\n--- scrolled ---\n" + scrolled_screen)
    handle.write("\n--- resized ---\n" + resized_screen)
    handle.write("\n--- back ---\n" + back_screen)
    handle.write("\n--- review ---\n" + review_screen)
    handle.write("\n--- transcript ---\n" + screen)
shutil.rmtree(work, ignore_errors=True)
print(report, end="")
sys.exit(0 if all(checks.values()) else 1)
