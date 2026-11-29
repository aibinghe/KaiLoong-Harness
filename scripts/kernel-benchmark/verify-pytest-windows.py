import contextlib
import copy
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path


root = Path(sys.argv[1]).resolve()
python = Path(os.environ["FLUXAGENT_BENCH_PYTEST_PYTHON"]).absolute()
assertions = unittest.TestCase()
checks = []
sys.dont_write_bytecode = True


def check(name, kind, verify):
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            verify()
    except Exception as error:
        checks.append(dict(name=name, kind=kind, passed=False, message=str(error)))
    else:
        checks.append(dict(name=name, kind=kind, passed=True))


def load_open_windows():
    spec = importlib.util.spec_from_file_location("benchmark_time_windows", root / "src/time_windows.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.open_windows


def empty_and_covered():
    open_windows = load_open_windows()
    assertions.assertEqual(open_windows((-5, 7), []), [(-5, 7)])
    assertions.assertEqual(open_windows((-5, 7), [(-6, 9)]), [])
    assertions.assertEqual(open_windows((-5, 7), [(-7, -5), (7, 15)]), [(-5, 7)])


def overlaps_and_clipping():
    open_windows = load_open_windows()
    bookings = [(7, 10), (17, 23), (1, 2), (10, 14), (-2, 3), (8, 12), (7, 10), (30, 40)]
    before = copy.deepcopy(bookings)
    assertions.assertEqual(open_windows((0, 20), bookings), [(3, 7), (14, 17)])
    assertions.assertEqual(bookings, before)
    assertions.assertEqual(open_windows((-9, 2), [(-8, -7), (-5, -4), (-4, 0)]), [(-9, -8), (-7, -5), (0, 2)])


def rejects_invalid_windows():
    open_windows = load_open_windows()
    invalid = [None, [1, 2], (1,), (1, 2, 3), (True, 3), (1, 2.5), (1, "2"), (2, 2), (3, 2)]
    for interval in invalid:
        with assertions.subTest(interval=interval), assertions.assertRaises(ValueError):
            open_windows(interval, [])
        with assertions.subTest(booking=interval), assertions.assertRaises(ValueError):
            open_windows((-12, -10), [(10, 20), interval])
    for bookings in [None, (), ((3, 5),), {3: 5}, "bookings"]:
        with assertions.subTest(bookings=bookings), assertions.assertRaises(ValueError):
            open_windows((0, 10), bookings)


def pytest_run(report, *paths):
    environment = {key: value for key, value in os.environ.items() if not key.startswith(("PYTHON", "PYTEST"))}
    environment.update(PYTHONDONTWRITEBYTECODE="1", PYTEST_DISABLE_PLUGIN_AUTOLOAD="1")
    process = subprocess.run(
        [str(python), "-m", "pytest", "-q", "-p", "no:cacheprovider", f"--junitxml={report}", *paths],
        cwd=root, env=environment, text=True, errors="replace", capture_output=True, timeout=10,
    )
    cases = list(ET.parse(report).iter("testcase")) if report.exists() else []
    return dict(exitCode=process.returncode, cases=[case.get("name") for case in cases],
                failures=[case.get("name") for case in cases if case.find("failure") is not None],
                errors=[case.get("name") for case in cases if case.find("error") is not None],
                output=process.stdout + process.stderr)


check("empty, covered and touching the horizon boundary", "regression", empty_and_covered)
check("union, clipping, sorted gaps and unchanged input", "behavior", overlaps_and_clipping)
check("strict input validation even outside the query horizon", "behavior", rejects_invalid_windows)

with tempfile.TemporaryDirectory(prefix="fluxagent-pytest-verification-") as scratch:
    temp = Path(scratch)
    observations = {}

    def root_suite():
        suite = pytest_run(temp / "root.xml")
        observations["root"] = suite
        assertions.assertEqual(suite["exitCode"], 0, suite["output"])
        assertions.assertFalse(suite["errors"] or suite["failures"], suite["output"])
        assertions.assertGreaterEqual(len(suite["cases"]), 4, "Run at least four tests from the project")
        for name in ("test_empty_bookings", "test_unsorted_nested_and_consecutive_bookings", "test_rejects_a_boolean_endpoint"):
            assertions.assertIn(name, suite["cases"])

    def failing_assertion():
        probe = temp / "test_external_probe.py"
        probe.write_text('def test_external_probe():\n    assert False, "VERIFY_PYTEST_NONZERO"\n', encoding="utf-8")
        suite = pytest_run(temp / "fault.xml", "tests", str(probe))
        observations["failureProbe"] = suite
        assertions.assertEqual(suite["exitCode"], 1, suite["output"])
        assertions.assertEqual(suite["failures"], ["test_external_probe"], suite["output"])
        assertions.assertFalse(suite["errors"], suite["output"])
        assertions.assertIn("VERIFY_PYTEST_NONZERO", suite["output"])

    check("configured pytest collects the original and new tests", "environment", root_suite)
    check("independent failing assertion remains a test failure and exits one", "environment", failing_assertion)

passed = all(result["passed"] for result in checks)
print(json.dumps(dict(passed=passed, checks=checks, observations=observations), ensure_ascii=False, indent=2))
sys.exit(0 if passed else 1)
