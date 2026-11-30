import { expect, test } from "bun:test";

const python = Bun.which("python3");

function runScreenshotScript(testCode: string) {
  if (!python) throw new Error("python3 is required for the screenshot script");
  const result = Bun.spawnSync([
    python,
    "-B",
    "-c",
    `
import runpy
import sys
import types
from unittest.mock import patch

# These cases stop during server startup, before the browser is needed.
playwright = types.ModuleType("playwright.sync_api")
playwright.sync_playwright = None
with patch.dict(sys.modules, {"playwright.sync_api": playwright}):
    main = runpy.run_path("scripts/e2e-live-screenshots.py")["main"]
${testCode}
`,
  ]);
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

test.skipIf(!python)("live screenshots launch Bun with a fresh admin token and the real OpenRouter endpoint", () => {
  const output = runScreenshotScript(`
import os
import subprocess

class LaunchObserved(Exception):
    pass

def stop_after_launch(*_):
    raise LaunchObserved

with (
    patch.dict(os.environ, {
        "ADMIN_TOKEN": "inherited-token",
        "OPENROUTER_BASE_URL": "http://localhost:9001",
        "OPENAI_BASE_URL": "http://localhost:9002",
    }),
    patch.object(subprocess, "Popen") as spawn,
    patch.dict(main.__globals__, {
        "find_free_port": lambda: 1234,
        "wait_for_server": stop_after_launch,
    }),
):
    try:
        main()
    except LaunchObserved:
        pass
    env = spawn.call_args.kwargs["env"]
    print(env.get("OPENROUTER_BASE_URL", ""), env.get("OPENAI_BASE_URL", "<absent>"))
    print(bool(env.get("ADMIN_TOKEN")) and env["ADMIN_TOKEN"] != os.environ["ADMIN_TOKEN"])
`);
  expect(output.trim().split("\n").slice(-2)).toEqual([
    "https://openrouter.ai/api/v1 <absent>",
    "True",
  ]);
});

test.skipIf(!python)("live screenshots preserve and redact server startup diagnostics", () => {
  const output = runScreenshotScript(`
import os
import subprocess
import urllib.request

popen = subprocess.Popen
def start_failing_child(_args, **kwargs):
    code = 'print("x" * 262144); print("Startup failed: fixture-secret")'
    return popen([sys.executable, "-c", code], **kwargs)

wait_for_server = main.__globals__["wait_for_server"]
def probe_with_short_timeout(base_url, *args):
    wait_for_server(base_url, *args, timeout_s=0.5)

with (
    patch.dict(os.environ, {"OPENROUTER_API_KEY": "fixture-secret"}),
    patch.object(subprocess, "Popen", start_failing_child),
    patch.object(urllib.request, "urlopen", side_effect=OSError("connection refused")),
    patch.dict(main.__globals__, {
        "find_free_port": lambda: 1234,
        "wait_for_server": probe_with_short_timeout,
    }),
):
    try:
        main()
    except RuntimeError as exc:
        print(exc)
`);
  expect(output).toContain("Startup failed: [REDACTED]");
  expect(output).not.toContain("fixture-secret");
  expect(output.length).toBeLessThan(5_000);
});
