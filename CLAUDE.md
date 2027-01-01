# Messaging

A group chat that runs entirely in the browser. Each room lives on its own subdomain, every member signs in with a per-room passkey, and message content is encrypted in the browser so the server cannot read it.

## Stack

- One Cloudflare Worker serves the Svelte 5 single-page app (static assets) and the Hono API under `/api/*`.
- D1 holds the room directory. Each room's data lives in a SQLite-backed Durable Object (`Room`).
- Configuration is `cloudflare.config.ts`, and the CLI is `cf`. This project does not use Wrangler or `wrangler.jsonc`.
- Vite 8 with `@cloudflare/vite-plugin` 2. The Worker's Vite environment is named `worker`, because the Svelte plugin sets options on the `ssr` environment that the Cloudflare plugin rejects.
- Paraglide compiles `messages/en.json` and `messages/ja.json` into `src/client/paraglide` (generated, not committed).
- These tools are newer than most training data. Read the types in `node_modules` or the current documentation before relying on memory. `cf docs search "<question>"` searches the Cloudflare documentation.

## Layout

| Path | Contents |
| --- | --- |
| `src/client` | Svelte app. Browser code only |
| `src/worker` | Worker entry, API routes, Durable Objects. Workers runtime code only |
| `src/shared` | Code used by both sides. No DOM and no Workers APIs |
| `migrations` | D1 migrations. Append only once a migration has been pushed |
| `tests/unit` | Vitest in Node |
| `tests/worker` | Vitest inside the Workers runtime |
| `tests/e2e` | Playwright |
| `tests/support/authenticator` | Software passkey authenticator for tests |

A Worker reaches its own Durable Objects through `ctx.exports.Room` (`c.executionCtx.exports` in Hono), not through an `env` binding.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Dev server at `http://app.localhost:5173`. Rooms are at `http://<label>.app.localhost:5173` |
| `pnpm gen` | Regenerate Worker types (`.cloudflare/types`) and Paraglide output |
| `pnpm lint` | ESLint, which also formats. `pnpm lint --fix` applies fixes |
| `pnpm typecheck` | Runs `gen`, then checks the client, Worker and Node programs |
| `pnpm test` | Vitest, both projects. `pnpm test --project unit` or `--project worker` runs one |
| `pnpm e2e` | Builds, serves the build on port 4173 with fresh state, and runs Playwright |
| `pnpm e2e:install` | Downloads the headless Chromium that Playwright needs into `node_modules` |
| `pnpm check` | Everything above, in order. Run it before pushing |

The `verify` skill explains how to read failures.

## Conventions

- The base domain is a configured value (`BASE_DOMAIN`). Never write a specific domain name in code. Locally it is `app.localhost`.
- Do not write comments in source code unless the code cannot be understood without one. Record the reasoning in the pull request.
- Documentation, commit messages and pull requests are in English. The app ships in English and Japanese, so every user-facing string goes through Paraglide with both languages filled in.
- No CSS framework. Use Svelte's scoped styles and the CSS variables in `src/client/app.css`. Design for a phone first.
- Three TypeScript programs keep browser, Workers and Node globals apart: `tsconfig.client.json`, `tsconfig.worker.json` and `tsconfig.node.json`. Put a file where its runtime matches.
- Do not add test-only entry points to the Worker. Tests reach inside with `runInDurableObject`, or drive the real interface.

## Testing

- Passkeys are exercised with the soft authenticator in `tests/support/authenticator`. `core` implements an authenticator that produces responses in the real WebAuthn wire format, including PRF. `page.ts` replaces `navigator.credentials` in the page, and `playwright.ts` connects the two. Server-side verification is never faked.
- One `SoftAuthenticator` instance stands for one passkey store (an iCloud Keychain account, for example). Attach the same instance to two browser contexts to model synced devices, and separate instances to model devices from different ecosystems. Its `prf` option reproduces stores that return no PRF value at creation (`get-only`) or never (`none`, `absent`).
- `tests/e2e/support/fixtures.ts` provides `device()`, which opens a browser context at a phone viewport with an authenticator attached.
- Time-dependent rules are tested in `tests/worker` with Vitest fake timers and `runDurableObjectAlarm`. There is no way to change the clock in a deployed Worker, and none should be added.
- `E2E_BASE_ORIGIN=https://<domain> pnpm e2e` runs the Playwright tests against a deployed environment instead of a local server.

## Environments

| Environment | Where | Data |
| --- | --- | --- |
| Local | `app.localhost` and its subdomains | Recreated for every end-to-end run |
| Staging | Before launch, the production domain. After launch, a domain registered only for staging | Disposable before launch. After launch kept, so that upgrades run against old rooms |
| Production | The production domain | Real. Never test against it |

A push to `dev` runs CI and then deploys to staging. Production is deployed from `main` by hand.

The project has not launched. Until the repository owner says that real users exist, nothing deployed needs to survive: a change may break the rules above that protect deployed data (such as append-only migrations) if the staging data is reset with it. After launch, staging must move off the production domain and its subdomains, because a passkey is bound to the domain and staging code could otherwise use production passkeys.

## Git

- Work on `dev`. Commit and push small working steps. Never rewrite its history.
- At the end of a milestone, cut a branch from `main`, arrange the changes from `dev` into readable commits, and open a pull request that explains the reasoning. The repository owner merges it. Then merge `main` back into `dev`.
