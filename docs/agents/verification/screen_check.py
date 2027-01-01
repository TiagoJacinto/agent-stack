"""Drive the built configurator in tmux and check the screen requirements.

Usage: python3 -I screen_check.py <repo-with-dist> <evidence-file>
Exit 0 only when every check passes. Numbers refer to requirements/cli-ux.md.
"""
import concurrent.futures
import json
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
CURSOR = re.compile(r"^│?\s?[>›] ", re.M)


class Screen:
    def __init__(self, cols, rows, prepare=None, args="create"):
        self.cwd = pathlib.Path(tempfile.mkdtemp(prefix="screen-check-"))
        if prepare:
            prepare(self.cwd)
        self.socket = f"sc-{uuid.uuid4().hex[:8]}"
        self.tmux("-f", "/dev/null", "new-session", "-d", "-s", "u", "-x", str(cols), "-y", str(rows),
                  "-c", str(self.cwd), f"PATH='{self.cwd}':$PATH bun '{CLI}' {args}; echo EXIT=$?; sleep 120")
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


def review_keeps_place():
    row = lambda text: next((line for line in text.splitlines() if CURSOR.match(line)), "")
    with Screen(80, 24) as s:
        s.keys("Down", "Down", "Down", "Down", "Down")
        before = row(s.text())
        s.keys("Enter", "Escape", pause=0.6)
        after = row(s.text())
        return bool(before) and before == after, f"{before!r} then {after!r}", s.text()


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


def escape_keeps_changes():
    with Screen(80, 24) as s:
        s.keys("Right", "Escape", pause=0.5)
        return not s.wait(lambda text: "EXIT=" in text, 1.5), "Esc does not discard a change silently", s.text()


def ctrl_c():
    with Screen(80, 24) as s:
        s.keys("C-c")
        return s.wait(lambda text: "EXIT=" in text, 5), "Ctrl+C exits", s.text()


def no_stray_codes(cols, rows):
    with Screen(cols, rows) as s:
        text = s.text()
        return "0;1820t" not in text and "10t" not in text, "no stray terminal codes", text


def hidden_rows(cols, rows):
    with Screen(cols, rows) as s:
        text = s.text()
        feature_rows = [line for line in text.splitlines() if "[ ]" in line or "[✓]" in line]
        blanks_among_items = False
        seen_item = False
        trailing_blank = False
        for line in text.splitlines():
            if not line.startswith("│"):
                continue
            body = line.split("││")[0]
            empty = body.strip("│ █") == ""
            if "[ ]" in line or "[✓]" in line:
                if trailing_blank:
                    blanks_among_items = True
                seen_item = True
                trailing_blank = False
            elif seen_item and empty:
                trailing_blank = True
        more_needed = any(line.startswith("↓") or line.startswith("↑") for line in text.splitlines())
        ok = not blanks_among_items and len(feature_rows) > 0
        if more_needed:
            ok = ok and ("more" in text)
        return ok, "hidden rows are announced and the list has no blank rows", text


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
    with Screen(80, 24, args="create --name shown --package-manager pnpm") as s:
        s.keys("Enter", pause=0.4)
        s.keys("Enter", pause=0)
        seen = s.wait(lambda text: "Installing" in text or "installing failed" in text or "Created" in text or "EXIT=" in text, 20)
        text = s.text()
        return seen, "progress or failure stays on screen while work happens", text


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
    **{f"{name} {cols}x{rows}": (lambda fn=fn, cols=cols, rows=rows: fn(cols, rows))
       for cols, rows in ((80, 24), (181, 49))
       for name, fn in (("18-20 choices retained", retained_choices),
                        ("8 required feature", required_cannot_be_removed),
                        ("19 review origins", origins_in_review),
                        ("1 shrinking list cursor", shrinking_list_keeps_cursor),
                        ("9 high rating help", high_rating_help),
                        ("13 installation failure", lambda c,r: failure_stage(c,r,"install")),
                        ("13 check failure", lambda c,r: failure_stage(c,r,"check")),
                        ("3 cancel installation", cancel_stops_work),
                        ("18 screen creates choices", create_from_screen))},
}


def run(item):
    name, check = item
    try:
        ok, reason, screen = check()
    except Exception as error:  # a broken check is a failure, never a pass
        ok, reason, screen = False, repr(error), ""
    return ok, f"{'PASS' if ok else 'FAIL'} {name}: {reason}", screen


with concurrent.futures.ThreadPoolExecutor(3) as pool:
    results = list(pool.map(run, CHECKS.items()))
EVIDENCE.write_text("\n\n".join(f"{line}\n{screen}" for _, line, screen in results))
print("\n".join(line for _, line, _ in results))
sys.exit(0 if all(ok for ok, _, _ in results) else 1)
