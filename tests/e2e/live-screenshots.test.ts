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
        "OPENROUTER_API_KEY": "fixture-key-not-real",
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

test.skipIf(!python)("live screenshots refuse to start without an OpenRouter key", () => {
  const output = runScreenshotScript(`
import os
import subprocess
from pathlib import Path
import tempfile

empty_home = tempfile.mkdtemp()
env = {k: v for k, v in os.environ.items() if k != "OPENROUTER_API_KEY"}
with (
    patch.dict(os.environ, env, clear=True),
    patch.object(subprocess, "Popen") as spawn,
    patch.dict(main.__globals__, {"REPO_ROOT": Path(empty_home), "HOME_DIR": Path(empty_home)}),
):
    import contextlib, io
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        code = main()
    print("OPENROUTER_API_KEY is required" in err.getvalue())
    print(code, spawn.called)
`);
  expect(output.trim().split("\n").slice(-2)).toEqual(["True", "2 False"]);
});

test.skipIf(!python)("live screenshots find internal_comment text in any DOCX part and flag identical comments", () => {
  const output = runScreenshotScript(`
import io
import zipfile

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as zf:
    zf.writestr("word/document.xml", f'<w:document {W}><w:body><w:p><w:ins><w:r><w:t>Escalate to </w:t></w:r><w:r><w:t>GC first</w:t></w:r></w:ins></w:p></w:body></w:document>')
    zf.writestr("word/comments.xml", f'<w:comments {W}><w:comment><w:p><w:r><w:t>Please narrow scope.</w:t></w:r></w:p></w:comment></w:comments>')
ops = [
    {"internal_comment": "Escalate to GC first", "comment_in_redline": "Narrow it."},
    {"internal_comment": "Please narrow scope.", "comment_in_redline": "Please narrow scope."},
    {"internal_comment": "Never shown", "comment_in_redline": "Other."},
]
leaks, identical = main.__globals__["find_internal_comment_leaks"](buf.getvalue(), ops)
print(leaks)
print(identical)
`);
  const lines = output.trim().split("\n");
  expect(lines.at(-2)).toBe("['Escalate to GC first']");
  expect(lines.at(-1)).toBe("['Please narrow scope.']");
});

test.skipIf(!python)("live screenshots use Playwright's Chromium unless CHROME_PATH is set", () => {
  const output = runScreenshotScript(`
kwargs = main.__globals__["chromium_launch_kwargs"]
print("executable_path" in kwargs({}))
print(kwargs({"CHROME_PATH": "/opt/chrome"})["executable_path"])
`);
  expect(output.trim().split("\n").slice(-2)).toEqual(["False", "/opt/chrome"]);
});
