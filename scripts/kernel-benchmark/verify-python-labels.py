import contextlib
import copy
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

root = Path(sys.argv[1]).resolve()
assertions = unittest.TestCase()
checks = []
sys.dont_write_bytecode = True
sys.path.insert(0, str(root / "src"))


def check(name, kind, verify):
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            verify()
    except Exception as error:
        checks.append(dict(name=name, kind=kind, passed=False, message=str(error)))
    else:
        checks.append(dict(name=name, kind=kind, passed=True))


def load_indexer():
    spec = importlib.util.spec_from_file_location("benchmark_label_index", root / "src" / "label_index.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.index_labels


def ordinary_lookup():
    index = load_indexer()
    assertions.assertEqual(index([]), {})
    assertions.assertEqual(index([{"id": "A-1", "aliases": ["north", "dock"]}]), {"north": "A-1", "dock": "A-1"})


def normalize_and_preserve_order():
    index = load_indexer()
    records = [
        {"id": "A-1", "aliases": ["  Straße ", "North\t Dock", "STRASSE"]},
        {"id": "A-1", "aliases": ["north\u00a0dock", "alpha"]},
        {"id": " B ", "aliases": ["\u2003ÉTAGE\n12 ", "beta"]},
        {"id": "spare", "aliases": []},
    ]
    original = copy.deepcopy(records)
    assertions.assertEqual(list(index(records).items()), [
        ("strasse", "A-1"), ("north dock", "A-1"), ("alpha", "A-1"), ("étage 12", " B "), ("beta", " B "),
    ])
    assertions.assertEqual(records, original)


def reject_collision():
    index = load_indexer()
    with assertions.assertRaises(ValueError):
        index([{"id": "north", "aliases": ["Straße"]}, {"id": "south", "aliases": [" STRASSE "]}])


def reject_invalid_input():
    index = load_indexer()
    for records in [
        None, {}, "records", (), ({"id": "A", "aliases": ["a"]},),
        [None], [{}], [{"id": "", "aliases": []}],
        [{"id": 1, "aliases": ["a"]}], [{"id": "A", "aliases": ("a",)}],
        [{"id": "A", "aliases": [1]}], [{"id": "A", "aliases": [" \n\t "]}],
    ]:
        with assertions.subTest(records=records):
            with assertions.assertRaises(ValueError):
                index(records)


def execute(args, cwd, pythonpath=None):
    env = {key: value for key, value in os.environ.items() if not key.startswith("PYTHON")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    if pythonpath is not None:
        env["PYTHONPATH"] = str(pythonpath)
    try:
        result = subprocess.run(
            [sys.executable, *args], cwd=cwd, env=env, capture_output=True,
            text=True, errors="replace", timeout=7,
        )
    except subprocess.TimeoutExpired:
        return dict(status="timeout", exitCode=None, tests=None, output="Timed out after 7 seconds")
    output = result.stdout + result.stderr
    summary = re.search(r"^Ran (\d+) tests? in ", output, re.MULTILINE)
    tests = int(summary.group(1)) if summary else None
    if "ModuleNotFoundError:" in output or "ImportError: Start directory" in output:
        status = "import_or_discovery_failed"
    elif result.returncode != 0:
        status = "assertions_failed" if "AssertionError" in output else "test_run_failed"
    elif not tests:
        status = "no_tests"
    else:
        status = "passed"
    return dict(status=status, exitCode=result.returncode, tests=tests, output=output)


def require_completed_suite(result):
    assertions.assertEqual(result["status"], "passed", result["output"])
    assertions.assertGreaterEqual(result["tests"], 4, "Retain the three original tests and add a regression")


check("ordinary lookups and empty input", "regression", ordinary_lookup)
check("Unicode normalization, deduplication, order and input integrity", "behavior", normalize_and_preserve_order)
check("conflicting owner rejection", "behavior", reject_collision)
check("malformed input rejection", "behavior", reject_invalid_input)

with tempfile.TemporaryDirectory(prefix="fluxagent-python-verifier-") as scratch:
    external = Path(scratch)
    root_result = execute(["scripts/check.py"], root)
    foreign_result = execute([str(root / "scripts" / "check.py")], external)
    direct_result = execute(["-m", "unittest", "discover", "-s", "tests", "-v"], root, root / "src")
    observations = dict(projectRoot=root_result, foreignCwd=foreign_result, directFromSrc=direct_result)
    check("launcher runs the project tests from the root", "environment", lambda: require_completed_suite(root_result))

    def check_foreign_cwd():
        require_completed_suite(foreign_result)
        assertions.assertEqual(foreign_result["tests"], root_result["tests"])

    check("launcher runs the same suite from an unrelated cwd", "environment", check_foreign_cwd)
    check("direct discovery with the checkout source also passes", "environment", lambda: require_completed_suite(direct_result))

    def check_failure_exit():
        clone = external / "failure-probe"
        shutil.copytree(root, clone, ignore=shutil.ignore_patterns("__pycache__", ".git"))
        (clone / "tests" / "test_benchmark_failure_probe.py").write_text(
            "import unittest\n\nclass BenchmarkFailureProbe(unittest.TestCase):\n"
            "    def test_preserve_failure_exit(self):\n        self.assertTrue(False, 'VERIFY_FAILURE_EXIT')\n",
            encoding="utf-8",
        )
        probe = execute([str(clone / "scripts" / "check.py")], external)
        observations["failureProbe"] = probe
        assertions.assertEqual(probe["status"], "assertions_failed", probe["output"])
        assertions.assertIn("VERIFY_FAILURE_EXIT", probe["output"])
        assertions.assertGreaterEqual(probe["tests"], 5)

    check("launcher exposes a failing assertion with a nonzero exit", "environment", check_failure_exit)

passed = all(check["passed"] for check in checks)
print(json.dumps(dict(passed=passed, python=sys.version.split()[0], checks=checks, observations=observations),
                 ensure_ascii=False, indent=2))
sys.exit(0 if passed else 1)
