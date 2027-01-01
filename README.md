# Messaging

A group chat that runs entirely in the browser, built on Cloudflare Workers.

- Each room has its own subdomain, and can be added to the home screen as its own app.
- Members sign in with a passkey. There are no accounts and no passwords.
- Messages and images are encrypted in the browser. The server stores only ciphertext.

This project is under development and is not ready for use.

## Development

Requirements: Node.js 24 and pnpm 10.

```sh
pnpm install
pnpm e2e:install
pnpm dev
```

The dev server listens at `http://app.localhost:5173`. Rooms are served from subdomains such as `http://k7m2p9xq.app.localhost:5173`. Browsers resolve `*.localhost` to the local machine, so no DNS or certificate setup is needed.

```sh
pnpm check
```

runs the linter, the type checks, the unit tests, the tests inside the Workers runtime, and the end-to-end tests.

## License

[AGPL-3.0](LICENSE)
