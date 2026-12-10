import os
from pathlib import Path
import subprocess
import tempfile
import unittest


RELEASE_SCRIPT = Path(__file__).resolve().parents[1] / "scripts/vps-release.sh"


class VpsReleaseTest(unittest.TestCase):
    def run_release(
        self,
        *,
        migration_result=0,
        proxy_status=200,
        p3005_first_deploy=False,
        retry_migration_result=0,
    ):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            commands = {
                "docker": '''
printf 'docker %s\n' "$*" >> "$CALLS"
if [[ "$2" == run ]]; then
  count=0
  if [[ -f "$RUN_COUNT_FILE" ]]; then count=$(cat "$RUN_COUNT_FILE"); fi
  count=$((count + 1))
  printf '%s' "$count" > "$RUN_COUNT_FILE"
  if [[ "$P3005_FIRST_DEPLOY" == 1 && "$count" == 1 ]]; then
    printf 'Error: P3005\nThe database schema is not empty.\n' >&2
    exit 1
  fi
  if [[ "$P3005_FIRST_DEPLOY" == 1 && "$count" == 3 ]]; then
    exit "$RETRY_MIGRATION_RESULT"
  fi
  exit "$MIGRATION_RESULT"
fi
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
            run_count = root / "run_count.txt"
            result = subprocess.run(
                ["bash", str(RELEASE_SCRIPT)],
                env={
                    **os.environ,
                    "PATH": f"{root}:{os.environ['PATH']}",
                    "CALLS": str(log),
                    "RUN_COUNT_FILE": str(run_count),
                    "MIGRATION_RESULT": str(migration_result),
                    "PROXY_STATUS": str(proxy_status),
                    "P3005_FIRST_DEPLOY": "1" if p3005_first_deploy else "0",
                    "RETRY_MIGRATION_RESULT": str(retry_migration_result),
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

    def test_p3005_baselines_existing_database_before_retrying(self):
        result, calls = self.run_release(p3005_first_deploy=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, [
            "docker compose build",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate deploy",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate resolve --applied 20261210040000_core_baseline",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate deploy",
            "docker compose up --detach --no-build --force-recreate --remove-orphans",
            "curl http://127.0.0.1:5000/api/readiness",
            "curl http://127.0.0.1:3000/api/readiness",
            "curl http://127.0.0.1:3000/",
        ])

    def test_p3005_failed_retry_leaves_running_services_in_place(self):
        result, calls = self.run_release(
            p3005_first_deploy=True,
            retry_migration_result=1,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(calls, [
            "docker compose build",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate deploy",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate resolve --applied 20261210040000_core_baseline",
            "docker compose run --rm --no-deps -T backend ./node_modules/.bin/prisma migrate deploy",
        ])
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
