# Operating the service

There is no screen for operators. Everything is done with one command line tool, from a computer that is signed in to the Cloudflare account (`pnpm exec cf auth login`):

```sh
BASE_DOMAIN=example.com pnpm operator --mode production status
```

`--mode` is `production`, `staging`, or `local` for the server that `pnpm dev` starts. The examples below leave out `BASE_DOMAIN` and `--mode`. Without a command, the tool lists everything it can do. With `--json` it prints plain results for scripts.

The tool writes a command into the database and asks the service to run it. There is no password and no administrative address on the internet: whoever may write to the database of your Cloudflare account is the operator.

`<room>` is the first part of the address of a room. For `https://k7m2p9xq.example.com` it is `k7m2p9xq`.

## Who may create rooms

| Command | Effect |
| --- | --- |
| `creation open` | Everybody may create rooms, within the limits. This is how it starts |
| `creation code` | Only people with a code may create rooms |
| `code --uses 5 --days 30 --note "book club"` | Makes a code for five rooms that works for 30 days, and prints a link that contains it. The link is shown only once |
| `codes` | Lists the codes that still work |
| `revoke <number>` | Takes a code back |
| `limits --day 100 --network 10` | Sets how many rooms can be created in a day, in total and from one network. Days begin at midnight UTC |

A code works in both modes, and its holder is not affected by the limits or by Turnstile.

### Turnstile

[Turnstile](https://developers.cloudflare.com/turnstile/) keeps programs from creating rooms. Create a widget for your domain in the Cloudflare dashboard, then:

```sh
pnpm operator --mode production turnstile <site key> <secret key>
```

It appears only on the page where rooms are created, never inside a room. `turnstile --remove` turns it off.

### Alerts

`alerts <https address>` names an address that receives a message when the limit of a day is reached. It takes the format of incoming webhooks of Slack and Discord. The command sends a test message. `alerts --remove` turns it off.

## Terms of use and privacy policy

```sh
pnpm operator --mode production legal --terms https://example.org/terms --privacy https://example.org/privacy
```

The links appear where rooms are created, where people accept an invitation, and in the settings of every room. With terms of use, the first two also say that going on means accepting them. The command replaces both links, so one that is left out disappears. `legal --remove` takes both away.

The addresses have to be on another domain than the service, because every subdomain of the service is a room.

## Rooms

| Command | Effect |
| --- | --- |
| `status` | Counts the rooms and shows the settings |
| `room <room>` | Shows when a room was created, how many members it has, how much it stores, and when it will be deleted |
| `capacity <room> <megabytes>` | Sets how much a room may store. It does not grow by itself after that |
| `address <room> <name>` | Gives a room an address of its own, such as `https://book-club.example.com` |
| `address <room> --remove` | Goes back to the random address |
| `delete <room> --yes` | Deletes a room with everything in it, at once and for good |

**A change of address signs everybody out.** All members enter again with their passkeys, add the room to the home screen again and turn notifications on again. So it is best done right after a room was created. The old address leads to the new one, and invitations keep working. After an address was removed, invitations that were made with it do not work any more.

### Limits that cannot be changed

- One network can send 3,000 requests a minute.
- One member can do about 200 things at once, such as sending or reacting, and then one a second. After that they are disconnected for a moment.
- A message counts 200 bytes in addition to its content, and keeps counting after it was deleted. So a room cannot be filled with an unlimited number of messages.

### What happens by itself

- A room starts with 50 MB. It grows to 500 MB once it is seven days old and at least two people have written in it.
- A room that was created but never set up is deleted after 24 hours.
- A room that nobody but its creator has entered is deleted after 30 days, with a warning a week before.
- A room in which nobody has written for six months gets a warning, and is deleted one month later if that does not change.

## When rooms stop working

Look at the log of the Worker in the Cloudflare dashboard (**Workers & Pages → messaging → Logs**). Every failure is written there with its reason, and nothing about who was there or what was written.

`Exceeded allowed rows read or written in Durable Objects free tier` means that the free plan of the whole Cloudflare account is used up for today. No room answers until midnight UTC, and then everything goes on by itself. If that happens with ordinary use, the service needs the paid plan.

## When somebody reports a room

You cannot read what is written in a room, see its images or learn the names of its members. What you can see is listed in [What is protected, and what is not](security.md). What you can do is look at the numbers (`room <room>`), make sure that no further rooms are created (`creation code`), and delete the room. If you need to know what was written, you depend on a member who shows it to you.
