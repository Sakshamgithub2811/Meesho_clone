#!/usr/bin/env python3
"""Run the checkout staging stack on macOS with loopback-only network access."""

import argparse
import json
import os
from pathlib import Path
import resource
import secrets
import shutil
import signal
import subprocess
import tempfile
import time
from urllib.parse import quote
from urllib.request import urlopen


REPO = Path(__file__).resolve().parent.parent
API_PORT, STORE_PORT, SMTP_PORT, INBOX_PORT, PG_PORT = 5019, 4179, 1029, 8029, 55458
AUTH_PORT, AUTH_HUB_PORT, AUTH_LOG_PORT = 9099, 4499, 4599
BROWSER_PORT = 9224


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (90, 90))
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024**2, 64 * 1024**2))
    resource.setrlimit(resource.RLIMIT_NPROC, (1024, 1024))


def wait_for_url(url, process, log_path, marker=None):
    for _ in range(60):
        if process.poll() is not None:
            raise RuntimeError(f"Service exited. See {log_path}")
        if marker and marker not in log_path.read_text():
            time.sleep(0.25)
            continue
        if url is None:
            return
        try:
            with urlopen(url, timeout=1) as response:
                if response.status == 200:
                    return
        except (OSError, TimeoutError):
            pass
        time.sleep(0.25)
    raise RuntimeError(f"Service did not become ready at {url}. See {log_path}")


def copy_stage(root):
    files = {
        "backend": ("index.js", "package.json", "test-supplier-auth.js", "src", "prisma", "tests", "node_modules"),
        "frontend": ("index.html", "package.json", "vite.config.js", "eslint.config.js", "jsconfig.json",
                     "serve-ssr.mjs", "src", "public", "tests", "node_modules"),
    }
    for name, paths in files.items():
        target = root / name
        target.mkdir()
        for path in paths:
            source = REPO / name / path
            subprocess.run(["/bin/cp", "-cR", str(source), str(target / path)], check=True, timeout=45)
    for path in ("backend/src", "backend/prisma", "frontend/public"):
        for entry in (root / path).rglob("*"):
            name = entry.name.lower()
            if entry.is_file() and (name.startswith(".env") or "serviceaccount" in name and name.endswith(".json")):
                entry.unlink()
    # The shared service worker contains Firebase project configuration. Disable push in staging.
    worker = root / "frontend/public/firebase-messaging-sw.js"
    worker.write_text("self.addEventListener('install', () => self.skipWaiting());\n")
    schema = root / "backend/prisma/schema.prisma"
    schema.write_text(schema.read_text().replace(
        '["native", "debian-openssl-3.0.x", "linux-musl-openssl-3.0.x"]', '["native"]', 1))
    shutil.copy2(REPO / "staging/checkout.mjs", root / "backend/staging-checkout.mjs")
    shutil.copy2(REPO / "staging/browser.mjs", root / "backend/staging-browser.mjs")


def run_stack(root, mailpit, serve, browser):
    copy_stage(root)
    home = Path.home()
    cache = root / ".cache/prisma"
    local_cache = home / ".cache/prisma/master"
    if local_cache.is_dir():
        cache.mkdir(parents=True)
        subprocess.run(["/bin/cp", "-cR", str(local_cache), str(cache / "master")], check=True, timeout=15)

    policy = root / "staging.sb"
    policy.write_text(f'''
(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (subpath "{root}") (literal "/dev/null"))
(deny file-read-data (subpath "{home}"))
(allow network-bind network-inbound (local unix-socket (path "{root}/.s.PGSQL.{PG_PORT}")))
(allow network-outbound (remote unix-socket (path "{root}/.s.PGSQL.{PG_PORT}")))
''' + "".join(
        f'(allow network-bind network-inbound (local tcp "localhost:{port}"))\n'
        f'(allow network-outbound (remote tcp "localhost:{port}"))\n'
        for port in (API_PORT, STORE_PORT, SMTP_PORT, INBOX_PORT, AUTH_PORT, AUTH_HUB_PORT, AUTH_LOG_PORT, BROWSER_PORT)
    ))

    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(root),
        "TMPDIR": str(root),
        "XDG_CACHE_HOME": str(root / ".cache"),
        "LC_ALL": "C",
        "LANG": "C",
        "TZ": "UTC",
        "VERCEL": "1",
        "NODE_ENV": "production",
        "DATABASE_URL": f"postgresql://meesho_staging@localhost:{PG_PORT}/meesho_staging?host={quote(str(root), safe='')}",
        "ALLOWED_ORIGINS": f"http://127.0.0.1:{STORE_PORT}",
        "JWT_SECRET": secrets.token_urlsafe(48),
        "PLATFORM_OWNER_EMAIL": "owner@local-staging.test",
        "ENABLE_REDIS": "false",
        "SMTP_HOST": "127.0.0.1",
        "SMTP_PORT": str(SMTP_PORT),
        "SMTP_USER": "staging@example.test",
        "SMTP_PASS": secrets.token_urlsafe(24),
        "STAGING_API_PORT": str(API_PORT),
        "STAGING_INBOX_PORT": str(INBOX_PORT),
        "STAGING_BROWSER_PORT": str(BROWSER_PORT),
        "SSR_PORT": str(STORE_PORT),
        "MP_SMTP_AUTH_ACCEPT_ANY": "true",
        "MP_SMTP_AUTH_ALLOW_INSECURE": "true",
        "RAZORPAY_KEY_ID": "rzp_test_local_staging",
        "RAZORPAY_KEY_SECRET": secrets.token_urlsafe(48),
        "RAZORPAY_WEBHOOK_SECRET": secrets.token_urlsafe(48),
        "CHECKPOINT_DISABLE": "1",
        "PRISMA_GENERATE_SKIP_AUTOINSTALL": "true",
        "PRISMA_HIDE_UPDATE_MESSAGE": "true",
        "VITE_BACKEND_URL": f"http://127.0.0.1:{API_PORT}/api/v1",
        "VITE_FIREBASE_API_KEY": "local-staging-placeholder",
        "VITE_FIREBASE_AUTH_DOMAIN": "local-staging.invalid",
        "VITE_FIREBASE_PROJECT_ID": "demo-meesho-staging",
        "VITE_AUTH_EMULATOR_URL": f"http://127.0.0.1:{AUTH_PORT}",
        "FIREBASE_AUTH_EMULATOR_HOST": f"127.0.0.1:{AUTH_PORT}",
        "GCLOUD_PROJECT": "demo-meesho-staging",
        "FIREBASE_CLI_DISABLE_UPDATE_CHECK": "true",
        "NODE_OPTIONS": "--max-old-space-size=512",
        "VITE_FIREBASE_STORAGE_BUCKET": "local-staging.invalid",
        "VITE_FIREBASE_MESSAGING_SENDER_ID": "123456789012",
        "VITE_FIREBASE_APP_ID": "1:123456789012:web:0000000000000000",
    }
    env["DIRECT_URL"] = env["DATABASE_URL"]
    sand = ["/usr/bin/sandbox-exec", "-f", str(policy)]

    def run(*command, folder="backend", timeout=60, **kwargs):
        return subprocess.run([*sand, *command], cwd=root / folder, env=env, preexec_fn=limits,
                              timeout=timeout, check=True, **kwargs)

    children = []
    postgres_started = False

    def start(*command, folder="backend", name, sandbox=None, process_env=None):
        log = root / f"{name}.log"
        with log.open("w") as stream:
            child = subprocess.Popen([*(sandbox or sand), *command], cwd=root / folder,
                                     env=process_env or env, preexec_fn=limits,
                                     start_new_session=True, stdout=stream, stderr=subprocess.STDOUT)
        children.append(child)
        return child, log

    data = str(root / "pg")
    try:
        run("initdb", "-D", data, "-U", "meesho_staging", "-A", "trust", "--no-sync", "--no-locale", "-E", "UTF8",
            stdout=subprocess.DEVNULL)
        run("pg_ctl", "-D", data, "-l", str(root / "postgres.log"), "-o",
            f"-h '' -p {PG_PORT} -k {root}", "-w", "-t", "10", "start")
        postgres_started = True
        run("psql", "-X", "-h", str(root), "-p", str(PG_PORT), "-U", "meesho_staging",
            "-d", "postgres", "-c", "CREATE DATABASE meesho_staging", "-v", "ON_ERROR_STOP=1")
        run("node", "node_modules/prisma/build/index.js", "generate")
        run("node", "node_modules/prisma/build/index.js", "migrate", "deploy")
        if browser:
            test_env = {**env, "NODE_ENV": "test"}
            for key in ("DATABASE_URL", "DIRECT_URL", "FIREBASE_AUTH_EMULATOR_HOST", "SMTP_USER", "SMTP_PASS"):
                test_env.pop(key, None)
            for folder in ("backend", "frontend"):
                tests = sorted(str(path.relative_to(root / folder)) for path in (root / folder / "tests").glob("*.test.js"))
                subprocess.run([*sand, "node", "--test", "--test-isolation=none", *tests],
                               cwd=root / folder, env=test_env, preexec_fn=limits, timeout=60, check=True)
            run("node", "node_modules/eslint/bin/eslint.js", "src", folder="frontend")

        config = root / "firebase.json"
        config.write_text(json.dumps({"emulators": {
            "auth": {"host": "127.0.0.1", "port": AUTH_PORT},
            "hub": {"host": "127.0.0.1", "port": AUTH_HUB_PORT},
            "logging": {"host": "127.0.0.1", "port": AUTH_LOG_PORT},
            "ui": {"enabled": False},
        }}))
        emulator, emulator_log = start("firebase", "emulators:start", "--only", "auth",
                                       "--project", env["GCLOUD_PROJECT"], "--config", str(config), name="auth")
        wait_for_url(None, emulator, emulator_log, "All emulators ready")

        inbox, inbox_log = start(str(mailpit), "--listen", f"127.0.0.1:{INBOX_PORT}",
                                 "--smtp", f"127.0.0.1:{SMTP_PORT}", name="mailpit")
        wait_for_url(f"http://127.0.0.1:{INBOX_PORT}/api/v1/messages", inbox, inbox_log)
        run("node", "node_modules/vite/bin/vite.js", "build", "--configLoader", "runner", folder="frontend")
        run("node", "node_modules/vite/bin/vite.js", "build", "--ssr", "src/entry-server.jsx",
            "--outDir", "server-dist", "--configLoader", "runner", folder="frontend")
        storefront, storefront_log = start("node", "serve-ssr.mjs", folder="frontend", name="storefront")
        wait_for_url(f"http://127.0.0.1:{STORE_PORT}/", storefront, storefront_log)
        with urlopen(f"http://127.0.0.1:{STORE_PORT}/", timeout=4) as response:
            html = response.read()
            if response.headers.get("X-React-SSR") != "rendered" or b"Search for" not in html:
                raise RuntimeError("Homepage response is missing server-rendered storefront content")
        with urlopen(f"http://127.0.0.1:{STORE_PORT}/admin", timeout=4) as response:
            if response.headers.get("X-React-SSR") != "client" or response.headers.get("Cache-Control") != "private, no-store":
                raise RuntimeError("Private portal response used the wrong rendering or cache policy")
        print("PASS SSR HTTP: homepage contains rendered content, admin uses private no-store shell", flush=True)

        if not serve and not browser:
            run("node", "staging-checkout.mjs")
            return

        api_args = ("--serve", "--browser-fixtures") if browser else ("--serve",)
        api, api_log = start("node", "staging-checkout.mjs", *api_args, name="api")
        wait_for_url(f"http://127.0.0.1:{API_PORT}/api/readiness", api, api_log)
        for _ in range(60):
            logs = api_log.read_text()
            if all(mark in logs for mark in ("PASS prepaid:", "PASS COD:", "PASS wallet refund:")) and (
                not browser or (root / "backend/browser-fixtures.json").is_file()
            ):
                print("\n".join(line for line in logs.splitlines() if line.startswith("PASS ")), flush=True)
                print(f"Storefront http://127.0.0.1:{STORE_PORT}/", flush=True)
                print(f"OTP inbox http://127.0.0.1:{INBOX_PORT}/", flush=True)
                print(f"API readiness http://127.0.0.1:{API_PORT}/api/readiness", flush=True)
                print(f"Temporary runtime {root}", flush=True)
                break
            if api.poll() is not None:
                raise RuntimeError(logs)
            time.sleep(0.25)
        else:
            raise RuntimeError("Staging checkout did not complete: " + api_log.read_text())
        if browser:
            if browser.is_relative_to(home):
                browser_dir = root / "chromium"
                subprocess.run(["/bin/cp", "-cR", str(browser.parent), str(browser_dir)], check=True, timeout=30)
                browser = browser_dir / browser.name
            profile = root / "browser"
            profile.mkdir()
            browser_policy = root / "browser.sb"
            browser_policy.write_text(f'''
(version 1)
(allow default)
(deny network*)
(deny file-write*)
(deny file-read-data (subpath "{home}") (subpath "{root}"))
(allow file-read-data (subpath "{root / 'chromium'}") (subpath "{profile}"))
(allow file-write* (subpath "{profile}") (literal "/dev/null"))
(allow network-bind network-inbound (local tcp "localhost:{BROWSER_PORT}"))
''' + "".join(f'(allow network-outbound (remote tcp "localhost:{port}"))\n'
              for port in (API_PORT, STORE_PORT, AUTH_PORT)))
            browser_env = {key: env[key] for key in ("PATH", "LC_ALL", "LANG", "TZ")}
            browser_env.update(HOME=str(profile), TMPDIR=str(profile))
            # Nested Chromium sandbox initialization is unavailable under Seatbelt.
            # This dedicated profile applies to the browser and renderer processes.
            chrome, chrome_log = start(str(browser), "--headless", f"--remote-debugging-port={BROWSER_PORT}",
                                       f"--user-data-dir={profile}", "--renderer-process-limit=2", "--no-sandbox",
                                       "--disable-gpu", "--disable-background-networking", "--no-first-run",
                                       "--disable-breakpad", "--disable-crash-reporter",
                                       "--disk-cache-size=5242880", "--disable-component-update",
                                       "--js-flags=--max-old-space-size=256", "about:blank", name="browser",
                                       sandbox=["/usr/bin/sandbox-exec", "-f", str(browser_policy)],
                                       process_env=browser_env)
            wait_for_url(f"http://127.0.0.1:{BROWSER_PORT}/json/version", chrome, chrome_log)
            run("node", "staging-browser.mjs", timeout=150)
        if not serve:
            return
        while all(child.poll() is None for child in children):
            time.sleep(1)
    except Exception:
        for log in root.glob("*.log"):
            print(f"{log.name}:\n{log.read_text()[-3000:]}", flush=True)
        raise
    finally:
        for child in reversed(children):
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            except PermissionError:
                if child.poll() is None:
                    child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
        if postgres_started:
            run("pg_ctl", "-D", data, "-m", "fast", "-w", "-t", "10", "stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mailpit", type=Path, required=True, help="Path to the Mailpit binary")
    parser.add_argument("--serve", action="store_true", help="Keep staging available after verification")
    parser.add_argument("--browser", type=Path, help="Chromium executable for isolated role smoke tests")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: signal.raise_signal(signal.SIGINT))
    try:
        with tempfile.TemporaryDirectory(prefix="meesho-staging-", dir="/private/tmp") as tmp:
            run_stack(Path(tmp), args.mailpit.resolve(strict=True), args.serve,
                      args.browser.resolve(strict=True) if args.browser else None)
    except KeyboardInterrupt:
        pass
