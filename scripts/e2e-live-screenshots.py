#!/usr/bin/env python3
"""
Full end-to-end browser test with real OpenRouter calls and screenshots.
Verifies:
  1. Preact 11.2.0 Import Map UI renders cleanly with zero console/page errors.
  2. Real OpenRouter classification, chunked redlining (internal_comment vs comment_in_redline),
     and summary generation for:
       - Clean Mutual NDA (fixtures/small.docx)
       - Counterparty-redlined NDA (fixtures/counterparty-redlined.docx)
       - Non-legal document (fixtures/not-legal.docx)
  3. Deliverable DOCX never contains any internal_comment text.
  4. Saves full-page screenshots to docs/e2e-screenshots/.
"""

import io
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
HOME_DIR = Path.home()
W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
OUT_DIR = REPO_ROOT / "docs" / "e2e-screenshots"
FIXTURES = REPO_ROOT / "fixtures"


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_for_server(
    base_url: str, server: subprocess.Popen, timeout_s: float = 20.0
) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if (exit_code := server.poll()) is not None:
            raise RuntimeError(f"Server exited before readiness (code {exit_code})")
        try:
            with urllib.request.urlopen(f"{base_url}/api/mode", timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Server did not become ready at {base_url} within {timeout_s}s")


def server_log_tail(path: Path, env: dict[str, str]) -> str:
    with path.open("rb") as log:
        start = max(0, log.seek(0, os.SEEK_END) - 4096)
        log.seek(start)
        tail = log.read(4096)
    if start:
        tail = tail.partition(b"\n")[2]
    text = tail.decode("utf-8", errors="replace")
    for name in ("OPENROUTER_API_KEY", "OPENAI_API_KEY", "ADMIN_TOKEN"):
        if key := env.get(name, "").strip():
            text = text.replace(key, "[REDACTED]")
    return re.sub(r"sk-[A-Za-z0-9_-]+", "[REDACTED]", text).strip()


def wait_for_review_done(
    base_url: str, review_id: str, admin_headers: dict[str, str], timeout_s: float = 120.0
) -> dict:
    deadline = time.time() + timeout_s
    request = urllib.request.Request(f"{base_url}/api/reviews/{review_id}", headers=admin_headers)
    while time.time() < deadline:
        with urllib.request.urlopen(request, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if data.get("status") in ("done", "failed"):
                return data
        time.sleep(1.0)
    raise TimeoutError(f"Review {review_id} did not finish within {timeout_s}s")


def extract_docx_comments(docx_bytes: bytes) -> list[str]:
    with tempfile.NamedTemporaryFile(suffix=".docx") as tmp:
        tmp.write(docx_bytes)
        tmp.flush()
        with zipfile.ZipFile(tmp.name, "r") as zf:
            if "word/comments.xml" not in zf.namelist():
                return []
            xml_bytes = zf.read("word/comments.xml")
            root = ET.fromstring(xml_bytes)
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            comments = []
            for c in root.findall(".//w:comment", ns):
                texts = [t.text or "" for t in c.findall(".//w:t", ns)]
                comments.append("".join(texts).strip())
            return comments


def extract_docx_part_texts(docx_bytes: bytes) -> list[str]:
    """Visible text of every word/*.xml part (body, comments, headers, footers),
    one string per part, joining runs so text split across runs is matched."""
    texts: list[str] = []
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        for name in zf.namelist():
            if not (name.startswith("word/") and name.endswith(".xml")):
                continue
            root = ET.fromstring(zf.read(name))
            pieces = [
                el.text or ""
                for el in root.iter()
                if el.tag in (f"{W_NS}t", f"{W_NS}delText")
            ]
            texts.append("".join(pieces))
    return texts


def find_internal_comment_leaks(
    docx_bytes: bytes, applied_ops: list[dict]
) -> tuple[list[str], list[str]]:
    """Returns (leaks, identical). A leak is an internal_comment found in any
    DOCX part when it differs from that op's comment_in_redline. `identical`
    lists ops whose internal and redline comments match: their text is
    legitimately in the DOCX, so they are reported, not counted as leaks."""
    parts = extract_docx_part_texts(docx_bytes)
    leaks: list[str] = []
    identical: list[str] = []
    for op in applied_ops:
        ic = (op.get("internal_comment") or "").strip()
        cr = (op.get("comment_in_redline") or "").strip()
        if not ic:
            continue
        if ic == cr:
            identical.append(ic)
        elif any(ic in text for text in parts):
            leaks.append(ic)
    return leaks, identical


def resolve_openrouter_key(env: dict[str, str]) -> str:
    """Mirrors the server's lookup: OPENROUTER_API_KEY, then the repo .env,
    then ~/.env. Never prints the value."""
    if key := env.get("OPENROUTER_API_KEY", "").strip():
        return key
    for env_file in (REPO_ROOT / ".env", HOME_DIR / ".env"):
        try:
            lines = env_file.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for line in lines:
            stripped = line.strip().removeprefix("export ").strip()
            name, sep, value = stripped.partition("=")
            if sep and name.strip() == "OPENROUTER_API_KEY":
                if value := value.strip().strip("'\"").strip():
                    return value
    return ""


def chromium_launch_kwargs(env: dict[str, str]) -> dict:
    """Playwright's bundled Chromium by default; CHROME_PATH overrides it."""
    kwargs: dict = {"headless": True, "args": ["--no-sandbox", "--disable-gpu"]}
    if chrome := env.get("CHROME_PATH", "").strip():
        kwargs["executable_path"] = chrome
    return kwargs


def main() -> int:
    if not resolve_openrouter_key(dict(os.environ)):
        print(
            "OPENROUTER_API_KEY is required for live screenshots "
            "(set it in the environment, the repo .env or ~/.env).",
            file=sys.stderr,
        )
        return 2
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    port = find_free_port()
    base_url = f"http://127.0.0.1:{port}"
    tmp_dir = Path(tempfile.mkdtemp(prefix="pb-live-e2e-"))
    db_path = tmp_dir / "playbook.sqlite"
    log_path = tmp_dir / "server.log"

    env = os.environ.copy()
    env["PORT"] = str(port)
    env["PLAYBOOK_DB_PATH"] = str(db_path)
    env["SQLITE_DB_PATH"] = str(db_path)
    env["LLM"] = "openrouter"
    env["ADMIN_TOKEN"] = secrets.token_urlsafe(32)
    env["OPENROUTER_BASE_URL"] = "https://openrouter.ai/api/v1"
    env.pop("OPENAI_BASE_URL", None)
    admin_headers = {"authorization": f"Bearer {env['ADMIN_TOKEN']}"}

    server = None
    page_errors: list[str] = []
    console_errors: list[str] = []

    try:
        with log_path.open("wb") as log:
            server = subprocess.Popen(
                ["bun", "run", "backend/server.bun.ts"],
                cwd=str(REPO_ROOT),
                env=env,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        try:
            wait_for_server(base_url, server)
        except RuntimeError as exc:
            if diagnostics := server_log_tail(log_path, env):
                raise RuntimeError(f"{exc}\n{diagnostics}") from exc
            raise
        print(f"[e2e] Live Bun server ready at {base_url}")

        with sync_playwright() as p:
            browser = p.chromium.launch(**chromium_launch_kwargs(dict(os.environ)))
            try:
                context = browser.new_context(viewport={"width": 1440, "height": 960})
                context.route(
                    re.compile(rf"^{re.escape(base_url)}/api/(?:reviews|playbooks)(?:[/?]|$)"),
                    lambda route: route.continue_(headers={**route.request.headers, **admin_headers}),
                )
                page = context.new_page()
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on(
                    "console",
                    lambda msg: console_errors.append(msg.text)
                    if msg.type == "error"
                    else None,
                )

                # 0. Initial Demo Hub page (Cloudflare-ready landing page)
                page.goto(base_url, wait_until="networkidle")
                page.wait_for_selector("[data-testid='demo-hub-screen']", timeout=15000)
                page.wait_for_timeout(300)
                page.screenshot(path=str(OUT_DIR / "00-demo-hub.png"), full_page=True)
                print("[e2e] Saved 00-demo-hub.png")

                # 0b. Settings (OpenRouter BYOK config + Session-Exclusive Download Logs)
                page.click("header.app-header button:has-text('Settings')")
                page.wait_for_selector("[data-testid='settings-screen']", timeout=10000)
                page.fill("[data-testid='settings-openrouter-key']", "sk-or-v1-demo-test-key-00000000")
                page.click("button:has-text('Save Settings')")
                page.wait_for_selector("[data-testid='settings-saved-notice']", timeout=10000)
                with page.expect_download() as dl_info:
                    page.click("button:has-text('Download Session Logs')")
                dl_path = dl_info.value.path()
                dl_text = Path(dl_path).read_text(encoding="utf-8")
                dl_json = json.loads(dl_text)
                assert dl_json["schemaVersion"] == 1
                assert dl_json["totalCount"] >= 1
                assert "sk-or-v1-demo-test-key-00000000" not in dl_text, "API key leaked into downloaded session logs!"
                page.wait_for_timeout(300)
                page.screenshot(path=str(OUT_DIR / "08-settings-and-logs.png"), full_page=True)
                print(f"[e2e] Saved 08-settings-and-logs.png (downloaded {dl_json['totalCount']} session-only log events, zero secret leakage)")
                # Clear dummy BYOK key so live OpenRouter calls below use server key
                page.click("button:has-text('Clear Key')")
                page.wait_for_timeout(200)

                # 1. Playbook Builder home (Preact 11.2.0 Import Map)
                page.click("header.app-header button:has-text('Playbook Builder')")
                page.wait_for_selector("text=Process & Redline Agreement", timeout=15000)
                page.wait_for_timeout(300)
                page.screenshot(path=str(OUT_DIR / "01-builder-home.png"), full_page=True)
                print("[e2e] Saved 01-builder-home.png")

                # 2. Switch to Processor Dashboard
                page.click("text=Process & Redline Agreement")
                page.wait_for_selector("#processor-file", timeout=10000)
                page.wait_for_selector("text=11 playbooks loaded in catalog", timeout=10000)
                page.wait_for_timeout(300)
                page.screenshot(path=str(OUT_DIR / "02-processor-upload.png"), full_page=True)
                print("[e2e] Saved 02-processor-upload.png")

                # 3. Upload Clean Mutual NDA (real OpenRouter auto-classify + redline + summary)
                page.set_input_files("#processor-file", str(FIXTURES / "small.docx"))
                with page.expect_response(
                    lambda r: r.url.endswith("/api/reviews") and r.request.method == "POST"
                ) as resp_info:
                    page.click("button[type='submit']")
                nda_review_id = resp_info.value.json()["reviewId"]
                print(f"[e2e] Uploaded small.docx -> reviewId={nda_review_id}, waiting on real OpenRouter...")
                nda_review = wait_for_review_done(base_url, nda_review_id, admin_headers, timeout_s=120)
                assert nda_review["status"] == "done", f"NDA failed: {nda_review}"
                assert nda_review["outcome"] == "redlined", f"Unexpected NDA outcome: {nda_review}"

                # Verify deliverable DOCX does NOT contain any internal_comment text
                docx_request = urllib.request.Request(
                    f"{base_url}/api/reviews/{nda_review_id}/docx", headers=admin_headers
                )
                with urllib.request.urlopen(docx_request) as r:
                    nda_docx_bytes = r.read()
                docx_comments = extract_docx_comments(nda_docx_bytes)
                leaks, identical = find_internal_comment_leaks(
                    nda_docx_bytes, nda_review.get("applied_ops", [])
                )
                assert not leaks, f"LEAK: internal_comment text found in deliverable DOCX: {leaks!r}"
                if identical:
                    print(
                        f"[e2e] note: {len(identical)} op(s) use identical internal and "
                        "redline comments; that text is meant to be in the DOCX."
                    )
                print(
                    f"[e2e] NDA complete: applied_ops={len(nda_review.get('applied_ops', []))}, "
                    f"docx_comments={len(docx_comments)} (zero internal_comment leakage)"
                )

                # Wait for UI polling to reflect completed NDA + Attorney Skim View
                page.click("button:has-text('Refresh')")
                page.wait_for_selector("text=Download Redlined DOCX", timeout=15000)
                page.wait_for_timeout(500)
                page.screenshot(path=str(OUT_DIR / "03-nda-attorney-skim.png"), full_page=True)
                print("[e2e] Saved 03-nda-attorney-skim.png")

                # 4. Open Inline PDF Preview
                page.click("button:has-text('Show Inline PDF')")
                page.wait_for_selector("iframe", timeout=10000)
                page.wait_for_timeout(1500)
                page.screenshot(path=str(OUT_DIR / "04-nda-pdf-preview.png"), full_page=True)
                print("[e2e] Saved 04-nda-pdf-preview.png")

                # 5. Upload Counterparty-Redlined Draft (global assessment mode)
                page.set_input_files(
                    "#processor-file", str(FIXTURES / "counterparty-redlined.docx")
                )
                with page.expect_response(
                    lambda r: r.url.endswith("/api/reviews") and r.request.method == "POST"
                ) as resp_info:
                    page.click("button[type='submit']")
                cp_review_id = resp_info.value.json()["reviewId"]
                print(
                    f"[e2e] Uploaded counterparty-redlined.docx -> reviewId={cp_review_id}, waiting on real OpenRouter..."
                )
                cp_review = wait_for_review_done(base_url, cp_review_id, admin_headers, timeout_s=120)
                assert cp_review["status"] == "done", f"Counterparty draft failed: {cp_review}"
                assert cp_review["prior_draft"]["isCounterpartyResponse"] is True
                print(
                    f"[e2e] Counterparty draft complete: applied_ops={len(cp_review.get('applied_ops', []))}"
                )

                page.click("button:has-text('Refresh')")
                page.wait_for_selector("text=Counterparty Response (Global Assessment)", timeout=15000)
                page.wait_for_timeout(500)
                page.screenshot(
                    path=str(OUT_DIR / "05-counterparty-turn-skim.png"), full_page=True
                )
                print("[e2e] Saved 05-counterparty-turn-skim.png")

                # 6. Upload Non-Legal Document (13-way classifier rejection)
                page.set_input_files("#processor-file", str(FIXTURES / "not-legal.docx"))
                with page.expect_response(
                    lambda r: r.url.endswith("/api/reviews") and r.request.method == "POST"
                ) as resp_info:
                    page.click("button[type='submit']")
                nl_review_id = resp_info.value.json()["reviewId"]
                print(f"[e2e] Uploaded not-legal.docx -> reviewId={nl_review_id}, waiting on real OpenRouter...")
                nl_review = wait_for_review_done(base_url, nl_review_id, admin_headers, timeout_s=120)
                assert nl_review["status"] == "done", f"Not-legal failed: {nl_review}"
                assert nl_review["outcome"] == "rejected_not_legal", f"Unexpected outcome: {nl_review}"

                page.click("button:has-text('Refresh')")
                page.wait_for_selector("text=Not a Legal Document", timeout=15000)
                page.wait_for_timeout(500)
                page.screenshot(
                    path=str(OUT_DIR / "06-not-legal-rejected.png"), full_page=True
                )
                print("[e2e] Saved 06-not-legal-rejected.png")

                # 7. Switch to My Playbooks via shared editorial AppHeader
                page.click("header.app-header button:has-text('My Playbooks')")
                page.wait_for_selector("[data-testid='library-screen']", timeout=10000)
                page.wait_for_timeout(500)
                page.screenshot(
                    path=str(OUT_DIR / "07-library-view.png"), full_page=True
                )
                print("[e2e] Saved 07-library-view.png")
            finally:
                browser.close()

        assert len(page_errors) == 0, f"Browser page errors: {page_errors}"
        assert len(console_errors) == 0, f"Browser console errors: {console_errors}"
        print("[e2e] SUCCESS: All 7 screenshots captured with 0 page/console errors!")
        return 0
    finally:
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
