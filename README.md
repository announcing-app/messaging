# Messaging

A group chat for families, clubs and other small groups. It runs in the browser, on a server that you can run yourself, and the server cannot read what is written.

<img src="docs/images/room.png" width="320" alt="A room called Hiking club, with messages, a picture and reactions">

This project has not been released yet. Until then, data may be lost with any update.

## What it does

- **A room is an address.** Every room has its own, such as `https://k7m2p9xq.example.com`, and can be added to the home screen like an app.
- **A passkey is all you need.** There are no accounts and no passwords, and nobody asks for an email address or a phone number. People join with an invitation link and a passphrase, and come back with their fingerprint or face.
- **End-to-end encryption.** Messages, images, names, reactions and the text of notifications are encrypted in the browser.
- **Notifications** on phones and computers, also while the room is closed.
- **Several admins** can invite and suspend members, pass on their role, and delete the room.
- **English and Japanese.**

Rooms clean up after themselves: a room in which nobody has written for six months is deleted after a warning.

## What it does not do

- There are no replies, no editing, no read receipts and no search.
- A room has at most 50 members.
- Nobody can recover a room for you. If the only admin loses their passkeys, nobody can manage it any more.
- Encryption in a web page has a limit that every user should know: the page itself comes from the server. [What is protected, and what is not](docs/security.md) explains what that means.

## What people need to use it

| Device | Works with |
| --- | --- |
| iPhone, iPad | iOS 18.4 or later, Safari, iCloud Keychain |
| Android | Chrome with Google Password Manager or Samsung Pass |
| Mac | Safari or Chrome |
| Windows | Edge with Microsoft Password Manager |

The browsers inside other apps, such as LINE or Instagram, often cannot use passkeys. The page notices that and shows the way to the real browser.

## Run it yourself

It runs on Cloudflare, and the free plan is enough to start with. You need a domain of its own for it.

- [Run it yourself](docs/self-hosting.md): from nothing to a working service
- [Operating the service](docs/operating.md): who may create rooms, limits, addresses, and what to do when somebody reports a room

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

[CLAUDE.md](CLAUDE.md) describes the architecture, the conventions and the reasons behind them. It is written for coding agents, and is just as useful for people.

## License

[AGPL-3.0](LICENSE)
