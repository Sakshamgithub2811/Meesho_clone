# Local staging

The macOS launcher uses an isolated PostgreSQL database, Mailpit, the Firebase Auth emulator under a demo project, and a simulated payment gateway. Run it with Node 24, PostgreSQL 16 client tools, the Firebase CLI, Mailpit, and a local Chromium headless shell. Install the application dependencies before running the launcher.

```sh
python3 staging/run-local.py \
  --mailpit /path/to/mailpit \
  --browser /path/to/chrome-headless-shell \
  --serve
```

Include `--browser` to run the backend and frontend suites, lint, and sign-in smoke tests for the seeded role accounts. Omit `--serve` to shut down after the checks. The browser uses a disposable profile and a separate macOS sandbox with access to the staged frontend, API, and Auth emulator only.

| Service | Local address |
|---|---|
| Storefront | `http://127.0.0.1:4179/` |
| API readiness | `http://127.0.0.1:5019/api/readiness` |
| Mailpit | `http://127.0.0.1:8029/` |
| Firebase Auth emulator | `http://127.0.0.1:9099/` |

The browser signs in through the app’s forms using Firebase emulator accounts. The staging runner verifies emulator credentials for those fixtures and issues a signed local session for the API. The regular application token verifier uses its existing strict policy.

The React Router renderer serves initial HTML for supported public routes and hydrates it in Chromium. Account-specific routes use an uncached browser-rendered shell. The launcher verifies that distinction before exercising checkout. Prepaid capture is simulated and refunds in this suite credit the local customer wallet.
