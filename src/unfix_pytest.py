"""Pytest plugin that writes the result and the place of every test to $UNFIX_REPORT."""
import inspect
import json
import os

import pytest

results = {}
root = ""


def place(item):
    try:
        lines, start = inspect.getsourcelines(item.obj)
        return [str(item.fspath), max(start, 1), max(start, 1) + len(lines) - 1]
    except Exception:
        return [str(item.fspath), None, None]


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    # An attribute of the report also gets here from the processes of pytest-xdist
    (yield).get_result().unfix = place(item)


def pytest_runtest_logreport(report):
    path, start, end = getattr(report, "unfix", (None, None, None))
    result = results.setdefault(
        report.nodeid, {"file": path, "name": report.nodeid.split("::", 1)[-1], "line": start, "end": end, "status": None}
    )
    if report.failed:
        result["status"] = "failed"
        result["message"] = getattr(report, "longreprtext", "")[-2000:]
    elif report.skipped and result["status"] is None:
        result["status"] = "skipped"
    elif report.when == "call" and report.passed and result["status"] is None:
        result["status"] = "passed"


def pytest_collectreport(report):
    if report.failed and getattr(report, "fspath", None):
        path = os.path.join(root, str(report.fspath))
        results["file " + path] = {"file": path, "name": None, "status": "failed", "message": report.longreprtext[-2000:]}


def pytest_configure(config):
    global root
    root = str(getattr(config, "rootpath", None) or config.rootdir)


@pytest.hookimpl(trylast=True)
def pytest_sessionfinish(session):
    if not hasattr(session.config, "workerinput"):
        with open(os.environ["UNFIX_REPORT"], "w", encoding="utf-8") as file:
            json.dump(list(results.values()), file)
