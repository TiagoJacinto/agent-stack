"""Drive the built configurator in tmux and check the screen requirements.

Usage: python3 -I screen_check.py <repo-with-dist> <evidence-file>
Exit 0 only when every check passes. Numbers refer to requirements/cli-ux.md.
"""
import concurrent.futures
import json
import os
import shlex
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

CLI = pathlib.Path(sys.argv[1]).resolve() / "dist/cli.js"
EVIDENCE = pathlib.Path(sys.argv[2])
CURSOR = re.compile(r"^│?\s*[>›] ", re.M)
STRAY = re.compile(r"\x1b|(?<!\w)\[\??\d+(?:;\d+)*[A-Za-z]|(?<!\w)\d+(?:;\d+)+[A-Za-z]|(?<!\w)\d+t(?!\w)")


class Screen:
    def __init__(self, cols, rows, prepare=None, args="create", isolated_path=False):
        self.cwd = pathlib.Path(tempfile.mkdtemp(prefix="screen-check-"))
        working_directory = prepare(self.cwd) if prepare else None
        self.socket = f"sc-{uuid.uuid4().hex[:8]}"
        path = "/usr/bin:/bin" if isolated_path else "$PATH"
        bun = shutil.which("bun")
        self.tmux("-f", "/dev/null", "new-session", "-d", "-s", "u", "-x", str(cols), "-y", str(rows),
                  "-c", str(working_directory or self.cwd), f"PATH='{self.cwd}':{path} '{bun}' '{CLI}' {args}; echo EXIT=$?; sleep 120")
        self.wait(lambda text: "Formatting" in text or "EXIT=" in text, 15)

    def tmux(self, *args):
        return subprocess.run(["tmux", "-L", self.socket, *args], capture_output=True, text=True).stdout

    def text(self):
        return self.tmux("capture-pane", "-p", "-t", "u")

    def keys(self, *names, pause=0.08):
        for name in names:
            self.tmux("send-keys", "-t", "u", name)
            time.sleep(pause)

    def wait(self, done, seconds):
        end = time.time() + seconds
        while time.time() < end:
            if done(self.text()):
                return True
            time.sleep(0.1)
        return False

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.tmux("kill-server")
        shutil.rmtree(self.cwd, ignore_errors=True)


def one_cursor(cols, rows):
    with Screen(cols, rows) as s:
        bad = 0
        for key in ["Down"] * 40 + ["Up"] * 40:
            s.keys(key, pause=0.05)
            bad += len(CURSOR.findall(s.text())) != 1
        return bad == 0, f"{bad}/80 frames without exactly one cursor", s.text()


def scrollbar():
    column = lambda text: [line.split("││")[0][-1:] for line in text.splitlines() if "││" in line]
    with Screen(80, 24) as s:
        before = column(s.text())
        s.keys(*["Down"] * 40, pause=0.05)
        after = column(s.text())
        return "█" in before and before != after, "thumb must move when the list scrolls", s.text()


def plain_details():
    with Screen(80, 24) as s:
        s.keys("Down", "Down", "Down")
        text = s.text()
        return not re.search(r"\bid: |parent: |top-level capability|currently omitted", text), "no internal fields", text


def children_hidden():
    with Screen(181, 49) as s:
        before = s.text()
        return "Formatting" in before and "Anti-slop" not in before, "children hidden until the parent is selected", before


def existing_folder(name, args):
    def prepare(cwd):
        (cwd / name).mkdir()
        (cwd / name / "keep.txt").write_text("keep")
    with Screen(80, 24, prepare, args) as s:
        text = s.text()
        return "not empty" in text, "existing folder reported before any choice", text


def review_keeps_place(cols=80, rows=24):
    row = lambda text: next((line for line in text.splitlines() if CURSOR.match(line)), "")
    with Screen(cols, rows) as s:
        s.keys("Down", "Down", "Down", "Down", "Space", "Down", "Space", "Up", "Left", pause=0.1)
        before_text = s.text()
        before = row(before_text)
        s.keys("Enter", "Escape", pause=0.5)
        after_text = s.text()
        after = row(after_text)
        s.keys("Right", pause=0.2)
        opened = s.text()
        ok = bool(before) and before == after and "[✓] Linting" in after_text
        ok = ok and "[✓] Anti-slop" not in after_text and "[✓] Anti-slop" in opened
        return ok, f"cursor, selection and closed branch preserved: {before!r} then {after!r}", opened


def progress():
    with Screen(80, 24, args="create --name shown --package-manager bun") as s:
        s.keys("Enter", pause=0.5)
        s.keys("Enter", pause=0)
        seen = s.wait(lambda text: "nstalling" in text, 10)
        return seen, "says it is installing while it works", s.text()


def presets_combine():
    with Screen(80, 24) as s:
        s.keys("Right", "Right", "Right", "Down", "Right", "Space", pause=0.2)
        text = s.text()
        both = "◉ Medium" in text and "[✓] Control plane" in text
        return both, "Medium stays selected when Control plane is added", text


def escape_keeps_changes(cols=80, rows=24):
    with Screen(cols, rows) as s:
        s.keys("Right", "Escape", pause=0.25)
        warning = s.text()
        s.keys("Down", "Escape", pause=0.25)
        return "Esc again" in warning and not s.wait(lambda text: "EXIT=" in text, 1), "Esc warns again after another key", warning + "\n" + s.text()


def ctrl_c(cols=80, rows=24, page="configure"):
    prepare = fake_manager("install" if page == "failure" else "", 5 if page == "progress" else 0)
    with Screen(cols, rows, prepare, "create --name app") as s:
        if page != "configure": s.keys("Enter", pause=0.25)
        if page in ("progress", "failure"):
            s.keys("Enter", pause=0.15)
            if not s.wait(lambda text: "Installing with" in text if page == "progress" else "installing failed" in text, 15):
                return False, f"{page} screen did not appear", s.text()
        s.keys("C-c")
        exited = s.wait(lambda text: "EXIT=" in text, 5)
        state = s.tmux("display-message", "-p", "-t", "u", "alt=#{alternate_on} cur=#{cursor_flag} mouse=#{mouse_any_flag} kp=#{keypad_flag}").strip()
        tty = s.tmux("display-message", "-p", "-t", "u", "#{pane_tty}").strip()
        settings = subprocess.run(["stty", "-a", "-F", tty], capture_output=True, text=True).stdout.replace(";", " ").split()
        restored = state == "alt=0 cur=1 mouse=0 kp=0" and all(flag in settings for flag in ("icanon", "echo", "isig", "icrnl", "opost"))
        return exited and restored, "Ctrl+C exits and restores terminal modes", s.text() + "\n" + state + "\n" + " ".join(settings)


def no_stray_codes(cols, rows):
    with Screen(cols, rows) as s:
        frames = [s.text()]
        s.keys("Down", "Down", "Down", "Down", "Space", "Left", "Right", pause=0.1)
        frames.append(s.text())
        s.tmux("resize-window", "-t", "u", "-x", str(cols + 1), "-y", str(rows + 1))
        time.sleep(0.3)
        frames.append(s.text())
        s.tmux("resize-window", "-t", "u", "-x", str(cols), "-y", str(rows))
        time.sleep(0.3)
        frames.append(s.text())
        text = "\n".join(frames)
        return STRAY.search(text) is None, "no stray codes after keys and resize", text


def hidden_rows(cols, rows):
    with Screen(cols, rows, args="create --preset maximum,control-plane,ui-kit,browser-tests") as s:
        initial = s.text()
        if rows > 24:
            # All 33 features fit at 181x49. Reduce height to exercise overflow,
            # then restore it and check the requested full-size layout.
            s.tmux("resize-window", "-t", "u", "-x", str(cols), "-y", "24")
            time.sleep(0.3)
        top = s.text()
        s.keys("Down", "Down", "Down", *(["Down"] * 18), pause=0.04)
        middle = s.text()
        s.keys(*(["Down"] * 45), pause=0.04)
        bottom = s.text()
        s.tmux("resize-window", "-t", "u", "-x", str(cols), "-y", str(rows))
        time.sleep(0.3)
        restored = s.text()
        up = lambda text: re.search(r"↑\s+\d+\s+more", text) is not None
        down = lambda text: re.search(r"↓\s+\d+\s+more", text) is not None
        ok = down(top) and up(middle) and down(middle) and up(bottom) and " ↓" in top
        for text in (top, middle):
            lines = [line.split("││")[0] for line in text.splitlines() if "││" in line]
            ok = ok and all("[ ]" in line or "[✓]" in line for line in lines)
        return ok and "Features" in restored, "overflow above and below is announced without blank rows", "\n---\n".join((initial, top, middle, bottom, restored))


def preset_descriptions(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Right", "Right", "Right", pause=0.15)
        medium = s.text()
        s.keys("Down", "Right", pause=0.15)
        include = s.text()
        ok = "strict" in medium and "lint" in medium and "Control plane" in include
        return ok, "strictness and Include presets say what they add", include


def locked_reason(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Down", "Down", "Down", pause=0.1)
        s.keys(*["Down"] * 13, "Space", pause=0.08)
        text = s.text()
        return "[locked" in text and "Secret scanning" in text, "a locked row says why", text


def ratings_explain(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Down", "Down", pause=0.15)
        text = s.text()
        return "Danger:" in text or "subtle mistake" in text, "ratings explain themselves", text


def review_before_create(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Enter", pause=0.4)
        text = s.text()
        return "Review" in text and "Next:" in text, "review appears before creating", text


def origin_labels(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Right", "Right", "Right", pause=0.2)
        text = s.text()
        return "Medium" in text and "[✓] Formatting" in text, "selected features say where they came from", text


def change_keeps_preset(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Right", "Right", "Right", "Down", "Down", "Down", "Space", pause=0.12)
        text = s.text()
        return "◉ Medium" in text and "[ ] Formatting" in text, "changing a feature keeps the preset selected", text


def failure_screen():
    return failure_stage(80, 24, "install")


def retained_choices(cols, rows):
    with Screen(cols, rows, args="create --preset medium,control-plane --without control-plane-health --features eslint") as s:
        s.keys("Down", "Right", "Right", "Space", "Enter", pause=0.15)
        text = s.text()
        s.keys(*["Down"] * 20, pause=0.04)
        text += s.text()
        ok = all(x in text for x in ("Medium", "Control plane", "UI kit", "without Health", "ESLint"))
        return ok, "preset changes preserve user additions and removals", text


def required_cannot_be_removed(cols, rows):
    with Screen(cols, rows, args="create --preset medium") as s:
        s.keys("Down", "Down", "Down", "Down", "Space", pause=0.15)
        text = s.text()
        blocked = "[✓] Linting" in text and "[locked:" in text and "Needed by" in text
        s.keys("Enter", pause=0.2)
        text += s.text()
        return blocked and "without Linting" not in text, "required feature stays selected with a reason", text


def origins_in_review(cols, rows):
    with Screen(cols, rows, args="create --preset medium,control-plane --without control-plane-health --danger 8 --features eslint") as s:
        s.keys("Enter", pause=0.2)
        text = s.text()
        s.keys(*["Down"] * 25, pause=0.035)
        text += "\n" + s.text()
        ok = all(x in text for x in ("From Medium", "From Control plane", "You chose", "ESLint", "From ratings", "Typed errors", "Mutation testing", "Added as needed", "Vite + React", "without Health"))
        return ok, "review identifies presets, user choices, ratings and dependencies", text


def fake_manager(failure, delay=0):
    def prepare(cwd):
        script = cwd / "pnpm"
        script.write_text("#!/bin/sh\necho \"$1\" >> ../commands\n" +
            (f"sleep {delay}\n" if delay else "") +
            (f'[ "$1" = "{failure}" ] && echo "simulated {failure} failure" >&2 && exit 1\n' if failure else "") + "exit 0\n")
        script.chmod(0o755)
    return prepare


def failure_stage(cols, rows, stage):
    with Screen(cols, rows, fake_manager(stage), "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.25)
        seen = s.wait(lambda t: "was created, but" in t, 15)
        text = s.text()
        if stage == "install":
            ok = "installing failed" in text and "✗ Installing" in text and "Running checks (not run)" in text
        else:
            ok = "checking failed" in text and "✓ Installing" in text and "✗ Running checks" in text
        s.keys("Escape")
        return seen and ok and s.wait(lambda t: "EXIT=" in t, 3), f"{stage} failure names its stage and can exit", text


def cancel_stops_work(cols, rows):
    def prepare(cwd):
        script = cwd / "pnpm"
        script.write_text('#!/bin/sh\necho "$1" >> ../commands\n(sleep 2; touch ../continued) &\nwait\n')
        script.chmod(0o755)
    with Screen(cols, rows, prepare, "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.25)
        seen = s.wait(lambda t: "Installing with" in t, 10)
        s.keys("C-c")
        exited = s.wait(lambda t: "EXIT=" in t, 3)
        time.sleep(2.5)
        commands = s.cwd / "commands"
        ran = commands.read_text() if commands.exists() else ""
        return seen and exited and "check" not in ran and not (s.cwd / "continued").exists(), "Ctrl+C stops install and its children before check starts", s.text() + ran


def shrinking_list_keeps_cursor(cols, rows):
    with Screen(cols, rows, args="create --preset control-plane") as s:
        s.keys("Down", "Down", "Down", *(["Down"] * 50), pause=0.035)
        s.keys("Tab", "Tab", "Tab", "Tab", "Right", "Space", "Tab", "Tab", pause=0.12)
        text = s.text()
        return len(CURSOR.findall(text)) == 1, "cursor remains visible after rows disappear", text


def high_rating_help(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Down", "Down", pause=0.15)
        text = s.text()
        return "mutation testing" in text and "independent review" in text, "danger help includes high rating suggestions", text


def create_from_screen(cols, rows):
    with Screen(cols, rows, fake_manager(""), "create --danger 8") as s:
        s.keys("Down", "Down", "Down", pause=0.15)
        for _ in range(35):
            if re.search(r"[›>] .*\[.\] ESLint", s.text()):
                break
            s.keys("Down", pause=0.04)
        selected = "ESLint" in s.text() and bool(re.search(r"[›>] .*\[.\] ESLint", s.text()))
        s.keys("Space", "Tab", "Tab", "Tab", "Right", "Down", "Right", "Space", "Enter", pause=0.15)
        review = s.text()
        s.keys("Enter", pause=0.1)
        finished = s.wait(lambda t: "EXIT=" in t, 15)
        manifest = s.cwd / "my-project/.agent-stack/manifest.json"
        data = json.loads(manifest.read_text()) if manifest.exists() else {}
        text = s.text()
        ok = selected and finished and "EXIT=0" in text and "Recreate:" in text and "Suggestions from project ratings:" in text
        ok = ok and "eslint" in data.get("features", []) and "control-plane-template" in data.get("features", [])
        ok = ok and "minimum" in data.get("presets", []) and "control-plane" in data.get("presets", [])
        return ok, "screen selections create the reviewed project and print a summary", review + "\n" + text


def navigate_feature(s, label):
    for _ in range(50):
        text = s.text()
        if re.search(r"[›>] .*\[.\] " + re.escape(label), text):
            return text
        s.keys("Down", pause=0.045)
    return s.text()


def rating_removal(cols, rows, preset, toggle_twice):
    with Screen(cols, rows, fake_manager(""), f"create --preset {preset}" if preset else "create") as s:
        s.keys("Down", "Down", "Down", pause=0.12)
        before = navigate_feature(s, "Strict types")
        s.keys(*(["Space"] * (2 if toggle_twice else 1)), pause=0.12)
        s.keys(*(["Tab"] * 5), *(["Space"] * 4), "Tab", pause=0.12)
        text = s.text()
        row = next((line for line in text.splitlines() if "Strict types" in line and "[" in line), "")
        s.keys("Enter", pause=0.15)
        review = s.text()
        s.keys("Enter", pause=0.1)
        finished = s.wait(lambda t: "EXIT=" in t, 15)
        output = s.text()
        manifest = s.cwd / "my-project/.agent-stack/manifest.json"
        data = json.loads(manifest.read_text()) if manifest.exists() else {}
        ok = "Strict types" in before and "[ ]" in row and "removed" in row
        ok = ok and "without Strict types" in review and "strict-types" not in data.get("features", [])
        compact = output.replace("\n", "")
        ok = ok and "--without strict-types" in compact and finished and "EXIT=0" in output
        if ok and "Recreate: " in compact:
            command = shlex.split(compact.split("Recreate: ", 1)[1].split("EXIT=", 1)[0].strip())
            command[command.index("--name") + 1] = "recreated"
            recreated = subprocess.run(["node", str(CLI), *command[1:]], cwd=s.cwd, env={**os.environ, "PATH": f"{s.cwd}:" + os.environ.get("PATH", "")}, capture_output=True, text=True, timeout=30)
            result_file = s.cwd / "recreated/.agent-stack/manifest.json"
            result = json.loads(result_file.read_text()) if result_file.exists() else {}
            ok = recreated.returncode == 0 and result.get("features") == data.get("features")
            output += "\nRecreate exit " + str(recreated.returncode) + "\n" + recreated.stderr
        return ok, "rating preserves a removal in screen, project and recreate command", text + "\n" + review + "\n" + output


def edit_name_middle(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Up", "Up", "Left", "Left", "Left", "x", "y", pause=0.12)
        text = s.text()
        return "my-projxyect" in text, "typing in the middle preserves the cursor", text


def long_failure(cols, rows):
    def prepare(cwd):
        script = cwd / "pnpm"
        script.write_text("#!/bin/sh\ni=0\nwhile [ $i -lt 60 ]; do echo noise-line-$i >&2; i=$((i+1)); done\necho REAL-ERROR >&2\nexit 1\n")
        script.chmod(0o755)
    with Screen(cols, rows, prepare, "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.2)
        seen = s.wait(lambda text: "installing failed" in text, 15)
        text = s.text()
        return seen and "REAL-ERROR" in text and "To finish:" in text, "failure shows the final error and recovery commands", text


def missing_pnpm(cols, rows):
    with Screen(cols, rows, args="create --name app", isolated_path=True) as s:
        s.keys("Enter", "Enter", pause=0.2)
        seen = s.wait(lambda text: "installing failed" in text, 15)
        text = s.text()
        return seen and "npm install -g pnpm@10.11.0" in text and text.count("finish:") == 1 and "       pnpm is not installed." in text, "missing pnpm has one complete set of recovery steps", text


def vite_origin(cols, rows):
    removed = ",".join("control-plane-" + name for name in ("overview", "health", "configuration", "operations", "diagnostics", "self-test"))
    with Screen(cols, rows, args=f"create --preset control-plane --without control-plane-template,{removed}") as s:
        s.keys("Enter", pause=0.2)
        text = s.text()
        return "Vite + React for" not in text and "Vite + React" in text, "preset origin has a real dependent", text


def stable_navigation(cols, rows):
    with Screen(cols, rows, args="create --preset medium") as s:
        failures = []
        frames = []
        for count in range(25):
            s.keys("Down", "Down", "Down", "Up", "Up", "Up", pause=0.025)
            text = s.text()
            frames.append(text)
            if any(name not in text for name in ("Name", "Manager", "Strictness", "Include", "Ratings", "Features")) or len(CURSOR.findall(text)) != 1:
                failures.append(count + 1)
            if re.search(r"↓\s+\d+\s+more", text):
                lines = [line.split("││")[0] for line in text.splitlines() if "││" in line]
                if any("[ ]" not in line and "[✓]" not in line for line in lines):
                    failures.append(count + 1)
        return not failures, f"25 repeated focus changes keep every row and one cursor; failures {failures}", "\n---\n".join(frames)


def paste_name_middle(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Up", "Up", "Left", "Left", "Left", pause=0.1)
        s.tmux("set-buffer", "pasted")
        s.tmux("paste-buffer", "-p", "-t", "u")
        time.sleep(0.3)
        s.keys("Z", pause=0.2)
        text = s.text()
        return "my-projpastedZect" in text, "paste and subsequent typing use the name cursor", text


def colored_failure(cols, rows):
    def prepare(cwd):
        script = cwd / "pnpm"
        script.write_text("#!/bin/sh\nprintf '\\033[31mred error\\033[0m\\n' >&2\nexit 1\n")
        script.chmod(0o755)
    with Screen(cols, rows, prepare, "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.2)
        seen = s.wait(lambda text: "installing failed" in text, 15)
        text = s.text()
        return seen and "red error" in text and STRAY.search(text) is None, "colored tool output is shown without control sequences", text


def paste_control_codes(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Up", "Up", pause=0.1)
        s.tmux("set-buffer", "x\x1b[31mred\x1b[0m\ty")
        s.tmux("paste-buffer", "-p", "-t", "u")
        time.sleep(0.3)
        text = s.text()
        return "my-projectxredy" in text and STRAY.search(text) is None, "pasted control codes do not appear in the name", text


def long_name_layout(cols, rows):
    name = "a" * (66 if cols == 80 else 200)
    with Screen(cols, rows) as s:
        s.keys("Up", "Up", pause=0.1)
        s.tmux("set-buffer", name)
        s.tmux("paste-buffer", "-p", "-t", "u")
        time.sleep(0.4)
        text = s.text()
        border = next((line for line in text.splitlines() if line.startswith("└") and "┘└" in line), "")
        ok = len(CURSOR.findall(text)) == 1 and "…" in next((line for line in text.splitlines() if "Name" in line), "") and all(label in text for label in ("Name", "Manager", "Strictness", "Include", "Ratings", "Features"))
        ok = ok and "[ ]" not in border and "[✓]" not in border and "█" not in border
        s.keys("Enter", pause=0.3)
        review = s.text()
        return ok and "Review" in review and name in re.sub(r"\s+", "", review), "long names leave rows and borders intact and remain complete in review", text + "\n---\n" + review


def name_cursor_review(cols, rows):
    with Screen(cols, rows) as s:
        s.keys("Up", "Up", "Left", "Left", "Left", "Enter", "Escape", "Z", pause=0.15)
        text = s.text()
        return "my-projZect" in text, "name cursor remains in place after review", text


def numbered_failure(cwd):
    script = cwd / "pnpm"
    script.write_text("#!/bin/sh\ni=0\nwhile [ $i -lt 70 ]; do echo line-$i >&2; i=$((i+1)); done\necho REAL-ERROR >&2\nexit 1\n")
    script.chmod(0o755)


def failure_resize_scroll(cols, rows):
    with Screen(cols, rows, numbered_failure, "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.2)
        if not s.wait(lambda text: "installing failed" in text, 15): return False, "failure not shown", s.text()
        s.tmux("resize-window", "-t", "u", "-x", "80", "-y", "24")
        time.sleep(0.3)
        s.keys(*(["Up"] * 90), pause=0.02)
        s.tmux("resize-window", "-t", "u", "-x", "181", "-y", "49")
        time.sleep(0.3)
        before = s.text()
        s.keys("Down", pause=0.2)
        after = s.text()
        return before != after, "failure scroll moves immediately after resize", before + "\n---\n" + after


def long_failure_heading(cols, rows):
    name = "a-rather-long-project-name-for-testing-layout-of-the-failure-screen-okay"
    with Screen(cols, rows, numbered_failure, f"create --name {name}") as s:
        s.keys("Enter", "Enter", pause=0.2)
        if not s.wait(lambda text: "installing failed" in text or "was created, but" in text, 15): return False, "failure not shown", s.text()
        text = s.text()
        numbers = [int(x) for x in re.findall(r"line-(\d+)", text)]
        consecutive = len(numbers) > 1 and all(b == a + 1 for a, b in zip(numbers, numbers[1:]))
        return consecutive and "REAL-ERROR" in text and "To finish:" in text, "long failure heading keeps error output consecutive", text


def progress_spacing(cols, rows):
    with Screen(cols, rows, fake_manager("", 5), "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.2)
        if not s.wait(lambda text: "Installing with" in text, 10): return False, "progress not shown", s.text()
        text = s.text()
        lines = text.splitlines()
        footer = next((i for i, line in enumerate(lines) if "ctrl+c stop" in line), -1)
        return footer > 0 and not lines[footer - 1].strip(), "progress footer has a blank line above it", text


def long_folder_notice(cols, rows, wide):
    def prepare(cwd):
        parts = ["界" * 30] * 5 if wide else ["client-projects-archive"] * 11
        directory = cwd.joinpath(*parts)
        directory.mkdir(parents=True)
        target = directory / "my-project"
        target.mkdir()
        (target / "keep.txt").write_text("existing")
        return directory
    labels = ("Name", "Manager", "Strictness", "Include", "Ratings", "Features")
    with Screen(cols, rows, prepare) as s:
        s.keys("Right", "Right", "Right", pause=0.15)
        initial = s.text()
        s.keys("Down", "Down", "Down", pause=0.1)
        bad = []
        last = initial
        initial_ok = (
            "Target directory is not empty:" in initial
            and all(label in initial for label in labels)
            and len(CURSOR.findall(initial)) == 1
        )
        for index in range(45):
            s.keys("Down", pause=0.025)
            last = s.text()
            border = next((line for line in last.splitlines() if line.startswith("└") and "┘└" in line), "")
            if (
                len(CURSOR.findall(last)) != 1
                or not all(label in last for label in labels)
                or "Target directory is not empty:" not in last
                or any(mark in border for mark in ("[ ]", "[✓]", "›", "█"))
            ):
                bad.append(index)
        return initial_ok and not bad, f"long {'CJK' if wide else 'ASCII'} folder notice with Medium preserves rows, cursor and borders; failures {bad}", initial + "\n---\n" + last


def capped_notice_details(cols, rows):
    def prepare(cwd):
        parts = ["client-projects-archive"] * 35
        directory = cwd.joinpath(*parts)
        directory.mkdir(parents=True)
        target = directory / "my-project"
        target.mkdir()
        (target / "keep.txt").write_text("existing")
        return directory
    labels = ("Name", "Manager", "Strictness", "Include", "Ratings", "Features")
    with Screen(cols, rows, prepare) as s:
        s.keys("Right", "Right", "Right", pause=0.15)
        top = s.text()
        lines = top.splitlines()
        top_border = next((i for i, line in enumerate(lines) if line.startswith("┌") and "┐┌" in line), -1)
        bottom_border = next((i for i, line in enumerate(lines) if line.startswith("└") and "┘└" in line), -1)
        between = lines[top_border + 1:bottom_border] if 0 <= top_border < bottom_border else []
        has_more_below = re.search(r"↓\s+\d+\s+more features", top) is not None
        list_ok = bool(between) and all("││" in line for line in between) and any(
            mark in line.split("││")[0] for line in between for mark in ("[ ]", "[✓]")
        )
        if has_more_below:
            list_ok = list_ok and all(
                any(mark in line.split("││")[0] for mark in ("[ ]", "[✓]")) for line in between
            )
        layout_ok = (
            all(label in top for label in labels)
            and "Target directory is not empty:" in top
            and re.search(r"› Strictness", top) is not None
            and len(CURSOR.findall(top)) == 1
            and list_ok
        )
        hint = "PgUp/PgDn scroll" in top
        if hint:
            s.keys(*(["PageDown"] * 8), pause=0.05)
            bottom = s.text()
            scrolled = (
                "production projects." in bottom
                and all(label in bottom for label in labels)
                and len(CURSOR.findall(bottom)) == 1
            )
            s.keys(*(["PageUp"] * 8), pause=0.05)
            restored = s.text()
            scrolled = scrolled and "How tightly agents are" in restored
        else:
            scrolled = "production projects." in top
        if cols == 80:
            scrolled = scrolled and hint and "…" in top
        return layout_ok and scrolled, "capped notice keeps settings and rows visible while details remain reachable", top + "\n---\n" + (bottom if hint else top)


def wide_review_path(cols, rows):
    parts = ["界" * 30] * 3
    def prepare(cwd):
        directory = cwd.joinpath(*parts)
        directory.mkdir(parents=True)
        (directory / "package.json").write_text('{"name":"test","packageManager":"pnpm@10.11.0"}')
        return directory
    with Screen(cols, rows, prepare, "merge .") as s:
        s.keys("Enter", pause=0.3)
        text = s.text()
        expected = str(s.cwd.joinpath(*parts))
        return "Review" in text and expected in re.sub(r"\s+", "", text), "wide folder path stays complete in Review", text


def wide_failure(cols, rows, kind):
    def prepare(cwd):
        script = cwd / "pnpm"
        if kind == "single":
            body = "i=0\nwhile [ $i -lt 60 ]; do echo line-$i >&2; i=$((i+1)); done\n" + "printf '%s\\n' '🚀" + "x" * (cols - 3) + "' >&2\n"
        elif kind == "emoji":
            body = "i=0\nwhile [ $i -lt 40 ]; do printf '%s\\n' '🚀" + "x" * (cols - 3) + "' >&2; i=$((i+1)); done\n"
        elif kind == "cjk":
            body = "i=0\nwhile [ $i -lt 40 ]; do printf '%s\\n' '日本語" + "x" * (cols - 3) + "' >&2; i=$((i+1)); done\n"
        else:
            body = "i=0\nwhile [ $i -lt 40 ]; do printf 'a\\tb\\t%s\\n' '" + "x" * (cols - 3) + "' >&2; i=$((i+1)); done\n"
        script.write_text("#!/bin/sh\n" + body + "echo REAL-ERROR >&2\nexit 1\n")
        script.chmod(0o755)
    with Screen(cols, rows, prepare, "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.2)
        seen = s.wait(lambda text: "installing failed" in text, 15)
        text = s.text()
        lines = [int(x) for x in re.findall(r"line-(\d+)", text)]
        consecutive = kind != "single" or (len(lines) >= 2 and lines[-1] == 59 and all(b == a + 1 for a,b in zip(lines,lines[1:])))
        marker = {"single": "🚀", "emoji": "🚀", "cjk": "日本語", "tabs": "a       b"}[kind]
        ok = seen and consecutive and marker in text and all(label in text for label in ("✗ Installing", "REAL-ERROR", "To finish:", "scroll error output", "enter or esc exit"))
        return ok, f"{kind} failure output fits without hidden rows", text


def merge_manager_spacing():
    with Screen(80, 24, args="merge .") as s:
        s.wait(lambda text: "auto (pnpm)" in text, 5)
        text = s.text()
        return "auto (pnpm) ◉ pnpm" in text, "auto-detected manager is separated from its options", text


def wide_lock_reasons():
    with Screen(181, 49, args="create --preset medium,control-plane") as s:
        text = s.text()
        lines = [line for line in text.splitlines() if "[✓] Linting" in line or "[✓] Control-plane template" in line]
        ok = len(lines) == 2 and all("[locked:" in line and "…" not in line for line in lines)
        return ok, "wide rows show readable dependency reasons", text


def long_title(cols, rows):
    with Screen(cols, rows, args="create --preset web-app") as s:
        s.keys("Down", "Down", "Down", pause=0.1)
        text = navigate_feature(s, "React Compiler (Oxc, experimental)")
        detail = "\n".join(line.split("││", 1)[1] if "││" in line else line.split("┐┌", 1)[1] for line in text.splitlines() if "││" in line or "┐┌" in line)
        return "React Compiler" in detail and "Oxc" in detail, "long feature title remains visible in details", text


def removed_preset_details(cols, rows):
    with Screen(cols, rows, args="create --preset control-plane") as s:
        s.keys("Down", "Down", "Down", pause=0.1)
        navigate_feature(s, "Health")
        s.keys("Space", pause=0.2)
        text = s.text()
        detail = " ".join(line.split("││", 1)[1].strip(" │") for line in text.splitlines() if "││" in line)
        return "Control plane" in detail and "preset" in detail and "removed" in detail, "removed feature identifies its preset", text


def failure_scroll(cols, rows):
    def prepare(cwd):
        script = cwd / "pnpm"
        script.write_text("#!/bin/sh\ni=0\nwhile [ $i -lt 70 ]; do echo line-$i >&2; i=$((i+1)); done\nexit 1\n")
        script.chmod(0o755)
    with Screen(cols, rows, prepare, "create --name app") as s:
        s.keys("Enter", "Enter", pause=0.2)
        if not s.wait(lambda text: "installing failed" in text, 15): return False, "failure not shown", s.text()
        s.keys(*(["Up"] * 90), pause=0.02)
        top = s.text()
        s.keys("Down", pause=0.2)
        below = s.text()
        return top != below, "scrolling down moves immediately after reaching the top", top + "\n---\n" + below


CHECKS = {
    "1 one cursor 80x24": lambda: one_cursor(80, 24),
    "1 one cursor 181x49": lambda: one_cursor(181, 49),
    "2 no stray codes 80x24": lambda: no_stray_codes(80, 24),
    "2 no stray codes 181x49": lambda: no_stray_codes(181, 49),
    "3 ctrl+c exits": ctrl_c,
    "4 scrollbar moves": scrollbar,
    "4 hidden rows 80x24": lambda: hidden_rows(80, 24),
    "4 hidden rows 181x49": lambda: hidden_rows(181, 49),
    "5 plain details": plain_details,
    "6 preset descriptions 80x24": lambda: preset_descriptions(80, 24),
    "6 preset descriptions 181x49": lambda: preset_descriptions(181, 49),
    "7 children hidden": children_hidden,
    "8 locked reason 80x24": lambda: locked_reason(80, 24),
    "8 locked reason 181x49": lambda: locked_reason(181, 49),
    "9 ratings explain 80x24": lambda: ratings_explain(80, 24),
    "9 ratings explain 181x49": lambda: ratings_explain(181, 49),
    "10 existing folder from --name": lambda: existing_folder("taken", "create --name taken"),
    "10 existing folder from the screen's name": lambda: existing_folder("my-project", "create"),
    "11 review keeps place": review_keeps_place,
    "12 esc keeps changes": escape_keeps_changes,
    "13 progress shown": progress,
    "14 review before create 80x24": lambda: review_before_create(80, 24),
    "14 review before create 181x49": lambda: review_before_create(181, 49),
    "16-18 presets combine": presets_combine,
    "19 origin labels 80x24": lambda: origin_labels(80, 24),
    "19 origin labels 181x49": lambda: origin_labels(181, 49),
    "20 change keeps preset 80x24": lambda: change_keeps_preset(80, 24),
    "20 change keeps preset 181x49": lambda: change_keeps_preset(181, 49),
    "failure screen": failure_screen,
    "8 wide lock reasons": wide_lock_reasons,
    "merge manager spacing": merge_manager_spacing,
    **{f"{name} {cols}x{rows}": (lambda fn=fn, cols=cols, rows=rows: fn(cols, rows))
       for cols, rows in ((80, 24), (181, 49))
       for name, fn in (("3 ctrl+c", ctrl_c),
                        ("3 ctrl+c review", lambda c,r: ctrl_c(c,r,"review")),
                        ("3 ctrl+c progress", lambda c,r: ctrl_c(c,r,"progress")),
                        ("3 ctrl+c failure", lambda c,r: ctrl_c(c,r,"failure")),
                        ("11 review keeps place", review_keeps_place),
                        ("12 esc keeps changes", escape_keeps_changes),
                        ("18-20 choices retained", retained_choices),
                        ("8 required feature", required_cannot_be_removed),
                        ("19 review origins", origins_in_review),
                        ("1 shrinking list cursor", shrinking_list_keeps_cursor),
                        ("9 high rating help", high_rating_help),
                        ("13 installation failure", lambda c,r: failure_stage(c,r,"install")),
                        ("13 check failure", lambda c,r: failure_stage(c,r,"check")),
                        ("3 cancel installation", cancel_stops_work),
                        ("18 screen creates choices", create_from_screen),
                        ("18 removed rating no preset", lambda c,r: rating_removal(c,r,"",True)),
                        ("18 removed rating Medium", lambda c,r: rating_removal(c,r,"medium",False)),
                        ("18 removed rating Minimum", lambda c,r: rating_removal(c,r,"minimum",True)),
                        ("1 editing name", edit_name_middle),
                        ("1 repeated navigation", stable_navigation),
                        ("1 paste in name", paste_name_middle),
                        ("1 long name layout", long_name_layout),
                        ("1 long ASCII folder notice", lambda c,r: long_folder_notice(c,r,False)),
                        ("1 long CJK folder notice", lambda c,r: long_folder_notice(c,r,True)),
                        ("1 capped notice details", capped_notice_details),
                        ("14 wide review path", wide_review_path),
                        ("2 paste control codes", paste_control_codes),
                        ("11 name cursor after review", name_cursor_review),
                        ("13 resize failure scroll", failure_resize_scroll),
                        ("13 long failure heading", long_failure_heading),
                        ("13 one wide failure line", lambda c,r: wide_failure(c,r,"single")),
                        ("13 repeated emoji failure", lambda c,r: wide_failure(c,r,"emoji")),
                        ("13 repeated CJK failure", lambda c,r: wide_failure(c,r,"cjk")),
                        ("13 tabbed failure", lambda c,r: wide_failure(c,r,"tabs")),
                        ("13 progress spacing", progress_spacing),
                        ("2 colored failure", colored_failure),
                        ("5 long details title", long_title),
                        ("19 removed preset details", removed_preset_details),
                        ("13 failure scroll", failure_scroll),
                        ("13 long failure", long_failure),
                        ("13 missing pnpm", missing_pnpm),
                        ("19 vite origin", vite_origin))},
}


def run(item):
    name, check = item
    try:
        ok, reason, screen = check()
    except Exception as error:  # a broken check is a failure, never a pass
        ok, reason, screen = False, repr(error), ""
    return ok, f"{'PASS' if ok else 'FAIL'} {name}: {reason}", screen


only = sys.argv[3] if len(sys.argv) > 3 else None
checks = CHECKS.items() if only is None else [(name, check) for name, check in CHECKS.items() if name == only]
if only is not None and not checks:
    raise SystemExit(f"Unknown check: {only}")
with concurrent.futures.ThreadPoolExecutor(3) as pool:
    results = list(pool.map(run, checks))
EVIDENCE.write_text("\n\n".join(f"{line}\n{screen}" for _, line, screen in results))
print("\n".join(line for _, line, _ in results))
sys.exit(0 if all(ok for ok, _, _ in results) else 1)
