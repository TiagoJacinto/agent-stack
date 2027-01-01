"""Create real projects from presets and check what they contain.

Usage: heavy python3 -I preset_check.py <repo-with-dist> <evidence-file> [--spelled-out] [--serial]

Each accepted case installs and runs the new project's own `check`, so exit 0 means the
combination works. --spelled-out passes the expected features through --features instead of
--preset: it tests the combinations before presets can express them, and skips the rules.
--serial creates one project at a time, which is light enough to run without `heavy`.
Exit 0 only when every case passes.
"""
import concurrent.futures
import json
import pathlib
import subprocess
import sys
import tempfile

CLI = pathlib.Path(sys.argv[1]).resolve() / "dist/cli.js"
EVIDENCE = pathlib.Path(sys.argv[2])
SPELLED_OUT = "--spelled-out" in sys.argv

MINIMUM = {"oxfmt", "oxlint", "anti-slop", "ultracite", "vitest", "agent-context",
           "github-actions", "gitleaks", "dependency-audit"}
LOW = MINIMUM | {"strict-types"}
MEDIUM = LOW | {"strict-lint"}
HIGH = MEDIUM | {"typed-errors", "property-testing", "mutation-testing"}
MAXIMUM = HIGH | {"state-machine-testing"}
PAGES = {f"control-plane-{page}" for page in
         ("overview", "health", "configuration", "operations", "diagnostics", "self-test")}
PRESETS = {
    "minimum": MINIMUM, "low": LOW, "medium": MEDIUM, "high": HIGH, "maximum": MAXIMUM,
    "web-app": {"vite-react"},
    "control-plane": {"vite-react", "control-plane-template"} | PAGES,
    "ui-kit": {"vite-react", "tailwind", "radix-ui", "shadcn-ui"},
    "browser-tests": {"playwright", "testing-library", "axe-checks"},
}
INCLUDES = ("web-app", "control-plane", "ui-kit", "browser-tests")
everything = lambda level: ",".join((level, *INCLUDES))

# (presets, package manager)
COMBINATIONS = [
    *[(level, "pnpm") for level in ("minimum", "low", "medium", "high", "maximum")],
    *[(name, "pnpm") for name in INCLUDES],
    *[(f"medium,{name}", "pnpm") for name in INCLUDES],
    (everything("maximum"), "pnpm"),
    (everything("maximum"), "bun"),
]
# (description, arguments, features that must be there, features that must not)
RULES = [
    ("preset plus one feature", "--preset medium --features typed-errors", MEDIUM | {"typed-errors"}, {"mutation-testing"}),
    ("preset plus a rating", "--preset minimum --danger medium", MINIMUM | {"strict-types", "strict-lint", "typed-errors"}, set()),
    ("preset without one page", "--preset medium,control-plane --without control-plane-health",
     MEDIUM | {"control-plane-template", "control-plane-overview"}, {"control-plane-health"}),
]
REFUSED = [
    ("two strictness levels", "--preset low,high"),
    ("unknown preset", "--preset medium,nonsense"),
]


def create(cwd, arguments):
    command = ["node", str(CLI), "create", "--name", "app", "--no-interactive", *arguments.split()]
    done = subprocess.run(command, cwd=cwd, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=300)
    manifest = cwd / "app/.agent-stack/manifest.json"
    features = set(json.loads(manifest.read_text())["features"]) if manifest.exists() else set()
    return done.returncode, features, done.stdout + done.stderr


def accepted(arguments, wanted, unwanted=frozenset(), exact=False):
    with tempfile.TemporaryDirectory(prefix="preset-check-") as folder:
        code, features, output = create(pathlib.Path(folder), arguments)
    extra = {f for f in features - wanted if not f.startswith("typescript-node-") and f != "obvious-scripts"} if exact else set()
    problems = [text for bad, text in [
        (code != 0, f"exit {code}"),
        (wanted - features, f"missing {sorted(wanted - features)}"),
        (unwanted & features, f"should not have {sorted(unwanted & features)}"),
        (extra, f"unexpected {sorted(extra)}"),
    ] if bad]
    return not problems, "; ".join(problems) or "created, installed and checked", output


def refused(arguments):
    with tempfile.TemporaryDirectory(prefix="preset-check-") as folder:
        code, _, output = create(pathlib.Path(folder), arguments)
        wrote = any(pathlib.Path(folder).iterdir())
    return code != 0 and not wrote, f"exit {code}, {'wrote files' if wrote else 'nothing written'}", output


def combination(presets, manager):
    wanted = set().union(*(PRESETS[name] for name in presets.split(",")))
    chosen = f"--features {','.join(sorted(wanted))}" if SPELLED_OUT else f"--preset {presets}"
    return lambda: accepted(f"{chosen} --package-manager {manager}", wanted, exact=True)


CHECKS = {f"{presets} ({manager})": combination(presets, manager) for presets, manager in COMBINATIONS}
if not SPELLED_OUT:
    CHECKS |= {name: (lambda a=a, w=w, u=u: accepted(a, w, u)) for name, a, w, u in RULES}
    CHECKS |= {name: (lambda a=a: refused(a)) for name, a in REFUSED}


def run(item):
    name, check = item
    try:
        ok, reason, output = check()
    except Exception as error:  # a broken check is a failure, never a pass
        ok, reason, output = False, repr(error), ""
    return ok, f"{'PASS' if ok else 'FAIL'} {name}: {reason}", output


with concurrent.futures.ThreadPoolExecutor(1 if "--serial" in sys.argv else 3) as pool:
    results = list(pool.map(run, CHECKS.items()))
EVIDENCE.write_text("\n\n".join(f"{line}\n{output}" for _, line, output in results))
print("\n".join(line for _, line, _ in results))
sys.exit(0 if all(ok for ok, _, _ in results) else 1)
