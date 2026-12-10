import os
from pathlib import Path
import subprocess
import tempfile
import unittest


RELEASE_SCRIPT = Path(__file__).resolve().parents[1] / "scripts/vps-release.sh"


class VpsReleaseTest(unittest.TestCase):
    def run_release(self, *, migration_result=0, proxy_status=200):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            commands = {
                "docker": '''
printf 'docker %s\n' "$*" >> "$CALLS"
if [[ "$2" == run ]]; then exit "$MIGRATION_RESULT"; fi
''',
                "curl": '''
url="${@: -1}"
printf 'curl %s\n' "$url" >> "$CALLS"
case "$url" in
  *:3000/api/readiness) printf '%s' "$PROXY_STATUS" ;;
  *) printf 200 ;;
esac
''',
                "sleep": "exit 0",
            }
            for name, command in commands.items():
                executable = root / name
                executable.write_text("#!/usr/bin/env bash\n" + command)
                executable.chmod(0o755)
            log = root / "calls.txt"
            result = subprocess.run(
                ["bash", str(RELEASE_SCRIPT)],
                env={
                    **os.environ,
                    "PATH": f"{root}:{os.environ['PATH']}",
                    "CALLS": str(log),
                    "MIGRATION_RESULT": str(migration_result),
                    "PROXY_STATUS": str(proxy_status),
                },
                capture_output=True,
                text=True,
                timeout=10,
            )
            return result, log.read_text().splitlines()

    def test_migrates_before_replacing_services(self):
        result, calls = self.run_release()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, [
            "docker compose build",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate deploy",
            "docker compose up --detach --no-build --force-recreate --remove-orphans",
            "curl http://127.0.0.1:5000/api/readiness",
            "curl http://127.0.0.1:3000/api/readiness",
            "curl http://127.0.0.1:3000/",
        ])

    def test_failed_migration_leaves_running_services_in_place(self):
        result, calls = self.run_release(migration_result=1)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(calls), 2)
        self.assertIn("The new release was not started", result.stderr)

    def test_unready_or_redirecting_storefront_fails_release(self):
        for status in (302, 503):
            with self.subTest(status=status):
                result, calls = self.run_release(proxy_status=status)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(calls.count("curl http://127.0.0.1:3000/api/readiness"), 15)
                self.assertEqual(calls[-1], "docker compose logs --tail=80 backend frontend")


if __name__ == "__main__":
    unittest.main()
