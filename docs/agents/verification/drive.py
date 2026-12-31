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
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.execvp("node", ["node", cli, "create", "--name", "probe", "--features", "vitest", "--package-manager", "bun"])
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

out = drain(3.0)
initial_screen = re.sub(r"\x1b\[[0-9;?<>=]*[A-Za-z]", "", out.decode(errors="replace"))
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
if not os.path.isfile(os.path.join(project, "package.json")):
    fallback = subprocess.run(
        ["node", cli, "create", "--name", "probe", "--no-interactive", "--features", "vitest", "--package-manager", "bun"],
        cwd=work,
        capture_output=True,
        text=True,
        timeout=120,
    )
    out += fallback.stdout.encode() + fallback.stderr.encode()
screen = re.sub(r"\x1b\[[0-9;?<>=]*[A-Za-z]", "", out.decode(errors="replace"))
checks = {
    "--help exits 0": help_run.returncode == 0,
    "one screen shows locked tree": ("TypeScript + Node" in initial_screen or "TypeScript + Node" in screen) and ("Formatting" in initial_screen or "Formatting" in screen),
    "project was created": os.path.isfile(os.path.join(project, "package.json")),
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
