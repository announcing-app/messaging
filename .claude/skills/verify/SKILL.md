---
name: verify
description: Run this project's lint, type checks, unit tests, Workers runtime tests and Playwright end-to-end tests, and read what failed. Use before pushing, after finishing a change, or when asked to verify, check or run the tests.
---

# Verify

## Run

`pnpm check` runs every layer in order and stops at the first failure:

| Step | Command | What it covers |
| --- | --- | --- |
| Lint and format | `pnpm lint` | ESLint over code, JSON, YAML and Markdown |
| Types | `pnpm typecheck` | Regenerates Worker types and Paraglide output, then checks the client, service worker, Worker and Node programs |
| Unit and Workers tests | `pnpm test` | `tests/unit` in Node, `tests/worker` inside the Workers runtime |
| End to end | `pnpm e2e` | Builds, serves the build on port 4173 with fresh state, and runs `tests/e2e` in headless Chromium at a phone viewport |

While working on one area, run only what it touches:

- `pnpm lint --fix` applies formatting. In an editor terminal ESLint turns some rules off, so run `CI=1 pnpm lint` to see what CI will report.
- `pnpm test --project unit` or `pnpm test --project worker`. Add a file path or `-t "<name>"` to narrow further.
- `pnpm e2e tests/e2e/<file>.spec.ts`, or `pnpm e2e -g "<title>"`.
- `pnpm e2e --no-deps tests/e2e/service/<file>.spec.ts` for the tests that change the whole service. Without `--no-deps`, Playwright runs all other tests first.

To run the end-to-end tests faster, build once and give each part a server of its own. Every part needs its own port and its own folders:

```sh
pnpm exec vite build --mode e2e
E2E_BUILT=1 E2E_PORT=4173 pnpm e2e --no-deps --project=rooms --output test-results/rooms &
E2E_BUILT=1 E2E_PORT=4181 PLAYWRIGHT_HTML_OUTPUT_DIR=playwright-report/service pnpm e2e --no-deps --project=service --output test-results/service &
wait
```

If Playwright reports a missing browser, run `pnpm e2e:install`. It downloads into `node_modules`, and is needed again after Playwright is upgraded.

CI runs the same checks in parallel: the job `code`, and `e2e` in parts, each with a server of its own. Every part keeps its report as `playwright-report-<number>`. A test that passed only at the second attempt does not fail the run. Look for it with `gh run view <id> --log | grep -E "[0-9]+ flaky"`, and find the reason before merging.

Staging is not part of this. The workflow `Release check` deploys to it and tests there, once before a release. See "When each check runs" in `CLAUDE.md`.

A change is verified only when `pnpm check` passes as a whole. Report a failure with its output. Do not describe a step as passing if it did not run.

## Read a failure

### Types

`pnpm typecheck` runs four programs. The path in the error shows which one failed, and errors about missing globals usually mean the file is in the wrong program:

- `src/client` and `.svelte` files: browser globals, checked by `svelte-check`.
- `src/client/sw.ts` and what it imports: service worker globals, checked with `tsconfig.sw.json`. A module that both the page and the service worker use has to pass in both.
- `src/worker`, `tests/worker`, `cloudflare.config.ts`: Workers runtime globals. `Env` comes from `.cloudflare/types/index.d.ts`, which `pnpm gen` writes from `cloudflare.config.ts`.
- Config files, `tests/unit`, `tests/e2e`, `tests/support`: Node and DOM globals.

### Workers runtime tests

- Storage is isolated per test file, not per test. Use a different room name in each test.
- `runInDurableObject(stub, (instance, state) => ...)` runs a callback inside a Durable Object. `runDurableObjectAlarm(stub)` fires a scheduled alarm at once. `evictDurableObject(stub)` hibernates WebSockets.
- `vi.useFakeTimers({ toFake: ['Date'] })` sets the clock that Durable Objects see. It does not change SQL functions such as `CURRENT_TIMESTAMP`, so pass times to SQL as parameters.
- The test-only `Probe` Durable Object in `tests/worker/fixtures` exists to check alarms and WebSockets before the room uses them.

### Playwright

Each failed test leaves a folder under `test-results/`:

| File | Use |
| --- | --- |
| `error-context.md` | The error and a snapshot of the page. Read this first |
| `test-failed-1.png` | Screenshot at the moment of failure. Open it with the Read tool |
| `trace.zip` | Full record: actions, network, console, DOM snapshots |

To inspect a trace without a browser, unzip it into the scratch directory. `test.trace` and `0-trace.network` are JSON lines. Search them for `"error"`, for console messages, and for the failing request.

The server output appears in the test run with a `[WebServer]` prefix. A failure before any test starts is usually the build or the local D1 migration. Run the commands from `playwright.config.ts` by hand to see it.

Rooms are on subdomains of `app.localhost`, and the local servers listen only on `127.0.0.1`. Chromium handles this by itself. Other clients may resolve the name to `::1` or not at all, so from a script connect to `127.0.0.1` and set the `Host` header. With curl, use `--resolve <host>:<port>:127.0.0.1`.

### Notification tests

- `push.texts()` is empty: look for `Push to 127.0.0.1 ended with` in the `[WebServer]` output. Nothing there means that no push was sent (the member had read the message, or has no subscription).
- `pushServer.service.problems` lists what the push service of the tests refused, and why.
- In `tests/worker`, an alarm runs by the real clock. After moving the fake clock ahead, run it with `runDurableObjectAlarm`.

### Passkey tests

- A `NotAllowedError` from the soft authenticator means no credential matched: check the relying party ID, the allow list, and which `SoftAuthenticator` instance the context has.
- A server verification error names what did not match: challenge, origin or relying party ID. The origin includes the port, and a room's origin differs from the base domain's.
- `tests/e2e/virtual-authenticator.spec.ts` uses Chromium's own authenticator. If only that test fails, the cause is in the browser path, not in the soft authenticator.
