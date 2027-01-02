# Messaging

A group chat that runs entirely in the browser. Each room lives on its own subdomain, every member signs in with a per-room passkey, and message content is encrypted in the browser so the server cannot read it.

## Stack

- One Cloudflare Worker serves the Svelte 5 single-page app (static assets) and the Hono API under `/api/*`.
- D1 holds the room directory, the settings of the operator and the limits on creating rooms. Each room's data lives in a SQLite-backed Durable Object (`Room`).
- Configuration is `cloudflare.config.ts`, and the CLI is `cf`. This project does not use Wrangler or `wrangler.jsonc`.
- Vite 8 with `@cloudflare/vite-plugin` 2. The Worker's Vite environment is named `worker`, because the Svelte plugin sets options on the `ssr` environment that the Cloudflare plugin rejects.
- Paraglide compiles `messages/en.json` and `messages/ja.json` into `src/client/paraglide` (generated, not committed).
- These tools are newer than most training data. Read the types in `node_modules` or the current documentation before relying on memory. `cf docs search "<question>"` searches the Cloudflare documentation.

## Layout

| Path | Contents |
| --- | --- |
| `src/client` | Svelte app. Browser code only |
| `src/client/sw.ts` | Service worker, built into the single file `/sw.js` |
| `src/worker` | Worker entry, API routes, Durable Objects. Workers runtime code only |
| `src/shared` | Code used by both sides. No DOM and no Workers APIs |
| `public` | Files served as they are: icons (rendered by `scripts/render-icons.mjs`) and `recover.js` |
| `migrations` | D1 migrations. Append only once a migration has been pushed |
| `scripts` | Command line tools, run by Node. `operator.ts` is the one for operators |
| `docs` | Guides for the people who run the service, and what it protects. Keep them true when the behaviour changes |
| `tests/unit` | Vitest in Node |
| `tests/worker` | Vitest inside the Workers runtime |
| `tests/e2e` | Playwright. `tests/e2e/service` holds the tests that change the whole service |
| `tests/support/authenticator` | Software passkey authenticator for tests |
| `tests/support/push` | Push service for tests |

A Worker reaches its own Durable Objects through `ctx.exports.Room` (`c.executionCtx.exports` in Hono), not through an `env` binding.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Dev server at `http://app.localhost:5173`. Rooms are at `http://<label>.app.localhost:5173` |
| `pnpm gen` | Regenerate Worker types (`.cloudflare/types`) and Paraglide output |
| `pnpm lint` | ESLint, which also formats. `pnpm lint --fix` applies fixes |
| `pnpm typecheck` | Runs `gen`, then checks the client, service worker, Worker and Node programs |
| `pnpm test` | Vitest, both projects. `pnpm test --project unit` or `--project worker` runs one |
| `pnpm e2e` | Builds, serves the build on port 4173 with fresh state, and runs Playwright |
| `pnpm e2e:install` | Downloads the headless Chromium that Playwright needs into `node_modules` |
| `pnpm operator` | The commands of the operator. Without arguments it lists them |
| `pnpm check` | Everything above, in order. Run it before pushing |

The `verify` skill explains how to read failures.

## Conventions

- The base domain is a configured value (`BASE_DOMAIN`). Never write a specific domain name in code. Locally it is `app.localhost`.
- Do not write comments in source code unless the code cannot be understood without one. Record the reasoning in the pull request.
- Documentation, commit messages and pull requests are in English. The app ships in English and Japanese, so every user-facing string goes through Paraglide with both languages filled in.
- No CSS framework. Use Svelte's scoped styles and the CSS variables in `src/client/app.css`. Design for a phone first.
- Four TypeScript programs keep browser, service worker, Workers and Node globals apart: `tsconfig.client.json`, `tsconfig.sw.json`, `tsconfig.worker.json` and `tsconfig.node.json`. Put a file where its runtime matches.
- `cloudflare.config.ts` must not import a file that the Worker imports. The Vite plugin hides the files of the configuration from the dev server, so `pnpm dev` stops working, and `pnpm check` does not notice.
- Do not add test-only entry points to the Worker. Tests reach inside with `runInDurableObject`, or drive the real interface.
- The Worker handles HTTP (cookies, origin check, input validation) and calls the `Room` Durable Object over RPC. Room methods return `{ ok, value }` or `{ ok, error }` instead of throwing. Inside a method, do every `await` first and then read and write SQLite in one synchronous block, because other requests can run during an `await`.
- A Durable Object is created only for a room listed in D1. Check the directory before calling `getByName`, so that requests to made-up subdomains do not create storage.
- Do not leave a timer running in the `Room` object. It cannot hibernate until the timer ends, and that includes `AbortSignal.timeout`. Use a timer that is cleared when the work is done.

## Directory and operators

- A room is reached at its permanent name (the random subdomain, which is also its identifier in keys and passkeys) or at one `alias`. Exactly one of the two is its address. The other answers `/api/site` with `moved`, and the page goes on to the address. The cookie, the key and the service worker belong to the address, so a change of address ends every entry pass.
- An address can be given to another room while a page is open, and somebody else can sign in to the same browser in another tab. Every request of a page therefore names its room and its member (the headers `X-Room` and `X-Member`, and `room` and `member` in the address of the socket). When either does not match, the answer is `moved` and the page loads again. Only the `Room` object itself says that a room was deleted, because the page then asks the browser to discard the passkeys.
- The Worker hashes the entry pass and hands the `Room` object a `PassClaim`. Routes for members go through `forMembers`, which answers a request without a pass before any object is woken. A connection that is refused is accepted and closed by the Worker, never by the object: an accepted socket that does not hibernate would keep the room awake.
- An answer that leads to another address contains only its first part (`label`). The browser checks it and builds the address itself (`src/client/site.ts`). It knows the base domain from the build (`src/client/lib/domain.ts`), and never from an answer.
- `recallEntry` remembers what the directory said for five seconds. `/api/site` always asks the database.
- The object of a room stores nothing until `create` runs, and deleting it leaves nothing. Every method looks the room up through `#room`, `#roomInSetup` or `#pass`, which find nothing before that and afterwards. A method that reads the tables in another way has to check `#created` itself.
- Operators have no screen and no secret. `scripts/operator.ts` writes a command into the table `operations` and calls `POST /api/operations`, which makes the Worker run what is waiting (`src/worker/operator.ts`). Being able to write to the database is the whole authority. The endpoint takes no input and reveals nothing, so anybody may call it. A command that has not been answered within two minutes is never run, so that one which was given up does not take effect later. Running a command twice has to be harmless, because one that was interrupted is run again.
- What an operator can change while the service runs is a row in the table `settings`, not a variable of the Worker. Without a row, the default in `src/worker/settings.ts` applies.
- `admit` in `src/worker/creation.ts` decides who may create a room. A valid code lets its holder past everything else. Without one, Turnstile comes first (when the operator has set its keys), then the limit of the day and that of the network. In IPv6 a network is a /64, and the /48 around it may create three times as many. Networks are stored as a keyed hash, and the key is deleted with its day.
- A deployed Worker runs `scheduled` once a day, which removes what is no longer needed from the directory: the networks of past days, codes that are used up, and commands that nobody asked about. There is no schedule locally.
- The same schedule visits every room once in 32 days (`src/worker/upkeep.ts`). Cloudflare gives up on an alarm after some failures, and a room that nobody opens would then never be deleted. The visit sets the alarm again, and removes entries of the directory whose room holds nothing.
- The script of Turnstile is loaded on the base domain only, and only when it is needed. It must never run on the address of a room, where it could read what is written.

## Headers

- `vite.config.ts` writes the headers of the pages into the file `_headers` of the build, because the rule for the base domain needs its name. The dev server and the Worker do not see that file. `src/worker/index.ts` sets the headers of the API (`ANSWER_HEADERS`).
- The content policy lets only our own files run, and lets a page talk only to its own origin. On the base domain it also allows Turnstile. Never add another origin for the rooms. An inline script, an inline `style` attribute and `fetch` of a `blob:` address are blocked as well.
- Every end-to-end test fails when the policy blocked something in one of its pages.
- Do not let browsers keep the files under `/assets/` without asking. Right after a deployment, such an address can answer with `index.html`, and that answer would be kept.

## Lifetime of a room

- `nextStep` in `src/worker/room/lifetime.ts` derives from the members and the stored messages what happens to a room next and when: a warning or its deletion. No date is stored anywhere. The periods are in `src/shared/lifetime.ts`.
- The object has one alarm, which notifications, the lifetime and the expiry of invitations share. `#wake` only brings it forward, and `alarm` ends by setting it for whatever comes first. The constructor reads it, and sets it when there is none.
- Deleting closes the room first (`closed_at`, the passes and the sockets), and then removes the directory entry and the storage. If that fails, the alarm repeats it every hour.
- The capacity grows when it matters: `expandCapacity` runs before every comparison with it and before it is shown. `capacity_fixed` means that an operator has chosen it.

## Keys

- The passkey's PRF output and the room's master key never leave the browser. The server stores only the master key wrapped for each passkey and for each unused invitation.
- The browser keeps the master key as a non-extractable `CryptoKey`, together with the room and the member that it was unwrapped for (`src/client/lib/keystore.ts`). Only a passkey proves who the member is. What the server says about it is checked against the stored key.
- The raw bytes of the master key exist in three situations and are zeroed afterwards: while a passkey is being added, while the admin area is open (to wrap the key for invitations), and while a person joins from an invitation. In the first two the member authenticates with a passkey first and the bytes are unwrapped from the server's copy.
- Whatever comes out of sealed data is checked again after opening: lengths, times, names, previews and images. The limits that a browser applies before sealing do not bind a member with changed software, and one value that makes the page throw stops the conversation for everybody.
- An image is shown only through `safeImage`. It reads the header as strictly as a decoder does, keeps only the parts that are needed, and then asks the browser for the size before anything is drawn.
- The PRF output is used once and overwritten (`once` in `src/client/lib/passkey.ts`). Wrapping refuses a key or an output that has already been overwritten.
- A passkey is discarded only when the server has refused it (`wasRefused`). When the answer was lost, the passkey may be registered, and the page leads to the entrance instead.
- Browsers send a request again by themselves when the connection closes before the answer arrives. Whatever can be carried out only once has to give the same answer again. An entry pass is therefore derived from the request that earns it (`#passFor`), which contains a secret that the database does not hold. The same request finds its own pass for five minutes (`#enteredBefore`), and nobody can make one from the database. A room is found again by the setup token, which the browser chooses (`createdBefore` in `src/worker/index.ts`). The page sends such a request up to three times itself (`postUntilAnswered`).
- Creating a passkey replaces the one that the store holds for the same member. So the page asks the service whether the link is still open before a creation, and checks that the passkey would belong to the right member. Only right after a prompt that came to nothing it does not ask again, in case a browser shows the prompt only directly after a tap. A tab that has entered tells the other tabs of the room (`BroadcastChannel`), and those that were waiting load again.
- An invitation belongs to the admin who issued it. It ends when they leave, are suspended, lose the role or are invited again. A member who is invited again loses the role of an admin, and comes back with the system message `returned`.
- An invitation link carries a secret after `#`, which is never sent. The invitation's identifier, and together with the passphrase a verifier and a wrapping key, are derived from it in `src/client/crypto/invite.ts`. The server sees the identifier and the verifier, and stores only a hash of the verifier. The passphrase itself is never sent.
- Text that the server must not read (usernames, the passphrase) is sealed with `src/client/crypto/sealed.ts`, which pads it to a fixed size so that the length is hidden too.
- A message body is sealed with `src/client/crypto/message.ts`, under a key derived for that one message and bound to the room, the sender and the message identifier. The server cannot move it to another sender or message. It contains the time of writing (`at`), which is shown when it differs from the time of the server. It is padded to a multiple of 64 bytes.
- The chat keeps what it has opened under everything that the seal binds, and opens it again when any of that differs. Never look up opened content by the identifier of the message alone.
- The preview that a notification shows is sealed with `src/client/crypto/preview.ts`, under its own key bound to the room, the sender and the message. It contains the time of writing and one line of at most 100 characters, padded to a fixed size. The line of an image is empty, which proves that an image was sent.
- Wherever a display name is shown to other members, the username stands next to it (`shownNames`, and `fullName` where there is only text). Do not try to recognize names that look alike instead.
- A member's display name and icon are sealed with `src/client/crypto/profile.ts`, under keys bound to the room and the member. Both are removed when an admin suspends the member, and stay when the member leaves. The icon is cut to a 128-pixel JPEG in the browser and padded to a fixed size. It is stored in the `Room` object, and other members fetch it one member at a time.
- A reaction is one emoji, sealed with `src/client/crypto/reaction.ts` under a key bound to the room, the member and the message, and padded so that every sealed reaction has the same length. The server knows who reacted to which message, not with what.
- An image and its thumbnail are sealed as bytes with `src/client/crypto/image.ts`, under two keys bound to the room, the sender and the message. The width, height and type are sealed as the body of the message. The browser accepts only WebP and JPEG as the type, because it opens the decrypted data. Images are not padded: the server sees their size.
- The server accepts a new passkey only from an entry pass that was issued by a passkey authentication within the last ten minutes (`RECENT_AUTH_LIFETIME`). Use the same check for other actions that need a fresh confirmation. Admin actions go through `#admin` in the `Room` object, which requires an admin's entry pass with that fresh authentication.
- `src/client/lib/passkey.ts` builds the JSON sent to the server by hand. Do not use `credential.toJSON()`: it includes the PRF output.
- The strings and layouts in `src/client/crypto` (PRF input, HKDF info, associated data, byte layout) and the user handle format in `src/shared/handle.ts` are permanent once a passkey exists on a deployed environment. `tests/unit/master-key.test.ts`, `invite.test.ts`, `sealed.test.ts`, `message.test.ts`, `preview.test.ts`, `reaction.test.ts`, `profile.test.ts` and `image.test.ts` pin them. To change one, add a new version next to the old one.

## Messages

- A page talks to its room over one WebSocket, `GET /api/room/socket`. The frames are defined in `src/shared/chat.ts`. The Worker checks the origin and passes the request to the `Room` object, which uses the Hibernation API.
- One member can only do so much at once (`src/worker/room/budget.ts`). Beyond that a socket is closed with the reason `slow_down`, after which the page waits for 20 seconds, and a request is answered with `slow_down`. Every new frame or writing method has to spend from that budget, and pays by size for what everybody else receives (`costOf`). Telling the room what was read has a budget of its own, so that reading a lively conversation does not use up what the member can write. What makes no sense costs as much as anything else.
- `hello` carries the identifier of the build. When it differs from the one of the page, the page loads again in a quiet moment (`src/client/lib/refresh.ts`). Pages can stay open for weeks, so the Worker has to understand the version before.
- A message has a sequence number (`seq`, its place in the conversation) and a revision (`rev`), which is raised above all others whenever it changes. Both are derived from the table, so a row of `messages` must never be removed. Every stored row counts against the limits of Cloudflare, so there is no counter to keep. A returning page sends the last revision it saw and receives what changed since then. If too much changed, it starts again from the latest page.
- A reaction is stored on its message. Setting or removing one stamps a new revision on the message and sends the message to every socket, the same way a deletion does.
- The browser chooses the message identifier, so that a send can be repeated after a reconnect without storing it twice. The sender is always the member of the entry pass, never a value from the frame.
- A socket belongs to the entry pass it was opened with. When that pass stops being valid, the room sends a `closed` frame and then closes the socket. The frame is required: the close code does not always reach the page (the local preview server does not deliver it).
- The answer to a ping comes from the platform, not from the object, and arrives even when the room cannot do anything. So a page that hears nothing for 20 seconds after it sent a message opens a new connection (`expectAnswer` in `src/client/lib/socket.ts`). `hello` gets 90 seconds, because it can be large and the network slow. After a silence it is asked for in its short form, and gets twice as long.
- Authenticating again in a browser that holds a pass of the same member renews that pass in place, so its sockets stay open.
- While the reader is at the end of a long conversation, the page keeps only its latest part (`latestOf` in `src/client/lib/timeline.ts`) and loads the rest again when somebody scrolls back. Whatever the page stores for each message has to be dropped there too (`dropOlder` in `Chat.svelte`), and only from the queue that handles the frames.
- The text of a message goes through `pieces`, which cuts long runs of letters. Without that, a browser shapes the rest of the run again for every line, and fifty messages full of the letter w freeze a phone for seconds. Only spaces, letters of another script and emoji really end such a run. Invisible characters and accents do not.
- `src/client/lib/timeline.ts` applies frames to the list of messages without touching the DOM. `src/client/lib/socket.ts` reconnects and reports the connection state. `Chat.svelte` stays mounted behind the settings and admin screens, so the connection and the scroll position survive.

## Images and storage

- An image is a message of the kind `image`. It is sent over HTTP as a form (`POST /api/room/images`), not over the socket, and then reaches everyone as a `message` frame. The sealed bytes are in the `images` table, apart from the messages, and are fetched one at a time.
- `src/client/lib/images.ts` redraws every image on a canvas before sending it. That limits the size and removes what the camera wrote into the file, such as the location.
- `src/client/lib/thumbnails.ts` loads the thumbnails near the visible part of a list, a few at a time, and keeps them in memory only. The chat and the image list share one instance, created in `Room.svelte`.
- `room.used` is the number of sealed bytes stored: message bodies, reactions, images, thumbnails and icons, and 200 bytes for each message, which also count after it was deleted. SQLite triggers maintain it, so code that writes these columns does not count anything itself. A new kind of stored content needs its own trigger and a term in `recountStorage`.
- An image is refused when it would exceed `room.capacity`. Text and reactions may exceed it by `TEXT_RESERVE`, so that a room that is full of images can still talk. System messages and icons are never refused.

## Notifications and the home screen

- A push subscription belongs to the entry pass it was made with and is deleted with it, so everything that ends a pass also ends its notifications.
- After a message, the `Room` object sets its alarm, and the alarm sends one push to each device, about the newest unread message. What is waiting is derived from `users.read_seq` and `push_subscriptions.notified_seq`; there is no list to keep in step. A member with an open socket first gets `READ_GRACE` to read the message. The page marks messages as read only while somebody is there: it is visible and had input in the last two minutes (`src/client/lib/presence.ts`). The alarm is shared with the lifetime of the room.
- The sender's browser seals the preview and sends it along with the message. The `previews` table keeps it only until every device has been told.
- The push is encrypted for the device (`src/worker/push/encrypt.ts`, RFC 8291) and padded, so that every push has the same size. Each room has its own VAPID key. The signed token is stored and reused for hours, because Apple asks senders not to renew it more than once an hour.
- The payload is a declarative push message with `mutable: true`. Safari hands it to the service worker as `event.notification`, accepts only a replacement that has `navigate`, and shows the message's own `body` (a fixed text chosen by the subscribing browser) if the service worker fails. Other browsers hand over the same JSON as `event.data`.
- The service worker takes nothing readable from the payload: the name of the room comes from the key store (from the payload only if the store is empty), the text from what it could open. It shows a fixed text of its own when it cannot open the preview, or not within three seconds. WebKit bug 283793 reports that `indexedDB`, which holds the key, is missing on iOS when a push wakes the service worker in the background. Nothing in the tests can show whether that still happens.
- `PUSH_HOSTS` in `cloudflare.config.ts` lists the push services the Worker may send to. A subscription anywhere else is refused, so that a member cannot make the Worker call an address of their choice.
- The service worker is registered when a member turns notifications on and unregistered when they turn them off or are no longer in the room. Registered means on. It has no `fetch` handler and caches nothing.
- The manifest comes from the Worker (`/api/room/manifest`), because it contains the room name. Only members get it, and the page links to it only after entering.
- `public/recover.js` reloads the page, three times at most, when a script or stylesheet under `/assets/` was not available. Files from elsewhere do not count. Right after a deployment, a location that does not have the new files yet answers with `index.html` instead.

## Testing

- Passkeys are exercised with the soft authenticator in `tests/support/authenticator`. `core` implements an authenticator that produces responses in the real WebAuthn wire format, including PRF. `page.ts` replaces `navigator.credentials` in the page, and `playwright.ts` connects the two. Server-side verification is never faked.
- One `SoftAuthenticator` instance stands for one passkey store (an iCloud Keychain account, for example). Attach the same instance to two browser contexts to model synced devices, and separate instances to model devices from different ecosystems. Its `prf` option reproduces stores that return no PRF value at creation (`get-only`) or never (`none`, `absent`). `device({ hybrid: [phone.authenticator] })` lets a device without a matching passkey use the phone's, the way signing in through a QR code does. New passkeys are still created on the device's own authenticator. The authenticator removes a passkey when the page signals that the server does not know it; `honorsSignals: false` reproduces a store that keeps it.
- `tests/e2e/support/fixtures.ts` provides `device()`, which opens a browser context at a phone viewport with an authenticator attached. `tests/e2e/support/flows.ts` creates rooms through the screens.
- `tests/worker/support/client.ts` provides `Browser`, a cookie jar that calls the Worker the way a page would, and helpers that create and enter rooms with a `SoftAuthenticator`. `connect()` opens the chat socket for a `Browser` and returns a `ChatSocket` to read frames from.
- `tests/support/push/core.ts` is a push service that checks the sender's token and decrypts what arrives, written independently of the code under test. Workers tests replace `fetch` with it. In Playwright, `pushableDevice()` opens a device whose subscriptions lead to it, and passes each push on to the service worker. Headless Chromium cannot show notifications, so `showNotification` is replaced, and `push.texts()` returns what would be on the screen. These tests are skipped against a deployed environment, which cannot reach the push service.
- In Playwright, `page.routeWebSocket` cuts and restores the chat connection (`tests/e2e/chat.spec.ts`). The same file checks that no frame, request or local state file contains what was written.
- A test that checks that something readable is absent from sealed data must search for a long text, or for one with a character that base64url does not have (`"prf`, not `prf`). A word of three or four letters matches random ciphertext by chance sooner or later.
- End-to-end tests create rooms with `createRoom`, which uses a creation code (`E2E_ROOM_CODE`), so that the limits do not apply. `tests/e2e/support/setup.ts` issues it.
- Tests that change the settings of the service, or that use the operator's commands a lot, belong in `tests/e2e/service`. They are the Playwright project `service`, which runs one test at a time after all others. Everything else is the project `rooms`.
- `tests/e2e/distrust.spec.ts` plays a server whose program is honest and whose data is not, `tests/e2e/hostile.spec.ts` a member with changed software, and `tests/e2e/repeat.spec.ts` lost answers and links that are open twice. `tests/e2e/accessibility.spec.ts` looks at every screen with axe, in both colour schemes. Add new screens to it.
- `operator()` in `tests/e2e/support/operator.ts` runs the real command line tool against the local server. `operate()` in `tests/worker/support/client.ts` runs a command inside the Workers runtime.
- Time-dependent rules are tested in `tests/worker` with Vitest fake timers and `runDurableObjectAlarm`. There is no way to change the clock in a deployed Worker, and none should be added.
- `E2E_BASE_ORIGIN=https://<domain> pnpm e2e` runs the Playwright tests that are marked `DEPLOYED` against a deployed environment instead of a local server, and all of them with `E2E_ALL=1`. Set `E2E_ROOM_CODE` to a code from `pnpm operator --mode staging code --uses 1000 --days 1 --json`. The names of the rooms are written to `test-results/rooms.txt`. The release check issues the code itself and deletes the rooms afterwards.
- A milestone is complete when `pnpm check` and CI pass. Never make work wait for a check by a person, such as a test on a real device, and never list one as a to-do. When automation cannot show something, write it down as an unverified assumption and continue.

## When each check runs

| When | What | Who waits for it |
| --- | --- | --- |
| While working | What the change touches | |
| Before a push | `pnpm check`, about two minutes | The push |
| Push to `dev` | The workflow `CI`: the same checks on a clean machine, in parallel | Nobody. Go on working, and look at the result before opening the pull request |
| Pull request | The workflow `CI`, two to three minutes | The merge |
| Before a release | The workflow `Release check`, started by hand on `main`: `CI` once more, and at the same time a deployment to staging with the tests that are marked `DEPLOYED` | The decision to release |
| Release | The workflow `Deploy to production`, started by hand on `main`. It refuses a commit that has not passed the release check | |

- Nothing is deployed by a push, and no change waits for staging. The local server runs the same runtime as Cloudflare, so it shows what our code does. `Release check` can also be started on `dev`, for a question that only a real environment can answer.
- A real environment differs in the address and its certificate, in what the zone adds to a page, in cookies and passkeys on a real domain, in sockets and uploads that cross a network, and in the order in which answers arrive. Mark a test `DEPLOYED` only if it covers one of these and no marked test does so yet. About ten are enough.
- Staging runs on the free plan, which allows 100,000 written rows a day for the whole account. All end-to-end tests together write about a quarter of that. When the rows are used up, no room answers until midnight UTC.
- An end-to-end test is for what a browser and the server do together. What the server decides alone belongs in `tests/worker`, and a single function in `tests/unit`. Do not test the same thing in two of them.
- `CI` should answer within three minutes. When it takes longer, add a part to the matrix in `.github/workflows/ci.yml`, or move a test to a lower layer.

## Environments

| Environment | Where | Data |
| --- | --- | --- |
| Local | `app.localhost` and its subdomains | Recreated for every end-to-end run |
| Staging | Before launch, the production domain. After launch, a domain registered only for staging | Disposable before launch. After launch kept, so that upgrades run against old rooms |
| Production | The production domain | Real. Never test against it |

The project has not launched. Until the repository owner says that real users exist, nothing deployed needs to survive: a change may break the rules above that protect deployed data (append-only migrations, permanent key formats) if the staging data is reset with it. After launch, staging must move off the production domain and its subdomains, because a passkey is bound to the domain and staging code could otherwise use production passkeys.

## Git

- Work on `dev`. Commit and push small working steps. Never rewrite its history.
- At the end of a milestone, cut a branch from `main`, arrange the changes from `dev` into readable commits, and open a pull request that explains the reasoning. Once its CI has passed, merge it with a merge commit, without asking: the repository owner has given standing permission for this repository. Then merge `main` back into `dev`.
