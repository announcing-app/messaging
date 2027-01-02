# What is protected, and what is not

The aim is simple: whoever runs the server, or gets hold of its data, cannot read what the members of a room write. This page describes how that works, and where it ends.

## What the server knows

| Encrypted in the browser, unreadable for the server | Readable for the server and its operator |
| --- | --- |
| Messages | Who wrote when, as a random identifier, and roughly how much |
| Images and their thumbnails | How large an image is |
| Usernames, display names and pictures of members | Who is a member, an admin, invited or suspended |
| Which emoji somebody reacted with | Who reacted to which message |
| The text of notifications | Which devices get notifications, and the address of their push service |
| The passphrase of the room | The name of the room and its region |
| | How far somebody has read, and when and with what kind of device they were last there |
| | System messages, such as "joined" or "left" |
| | The public keys of the passkeys |

Cloudflare carries every connection, so Cloudflare and the operator can also see IP addresses. The service itself stores them only as a keyed hash, to limit how many rooms can be created from one network, and deletes the key after a day. Single requests are not recorded in the logs.

Encrypted text is padded, so its length is visible only in steps of 64 bytes. Names, reactions, pictures of members and notifications always have the same length. The size of an image is not hidden.

## Keys

Each room has one random 256-bit master key. It is made in the browser of the person who creates the room, and never reaches the server in a readable form.

- **A passkey opens it.** A passkey can compute a secret that no other passkey can, after the device has checked a fingerprint, a face or a PIN (the PRF extension of WebAuthn). From that secret the browser derives a key with HKDF-SHA-256, and encrypts the master key with it (AES-256-GCM). The server keeps one such copy for each passkey.
- **Every piece of data has its own key**, derived from the master key with HKDF-SHA-256. Messages, images, names and reactions are encrypted with AES-256-GCM. The room, the sender and the identifier of the message are part of what is authenticated, so the server cannot present a message as somebody else's or move it elsewhere.
- **The time of writing is inside the message and the notification.** When it does not match the time at which the server says the message arrived, both are shown. A notification says when it was written, unless that was just now.
- **The browser keeps the master key** in a form that scripts can use but not read out, together with the room and the member it belongs to. It is removed when a member signs out, leaves, is suspended, or the room is deleted.

## Signing in

There are no accounts. Every member has a passkey for each room, and the server checks its signature, the origin of the page and that the device has verified the person. A passkey contains random identifiers and the name of the room, and no personal data. The server cannot tell from the passkeys that members of two rooms are the same person.

Members can choose a display name. Everybody sees the username that an admin gave them next to it, so that nobody can pass for somebody else.

After that, the browser holds an entry pass: a secret value in a cookie that scripts cannot read and that is sent only to this one room. The server stores a hash of it. A member has at most ten, can see them in the settings, and can end each of them, also the one of the browser in front of them. Admins can end those of others. What an admin does, and adding a passkey, needs a confirmation with a passkey that is not older than ten minutes.

## Invitations

An invitation link contains a random 256-bit secret after the `#`, which browsers never send to a server. Whoever opens it also needs the passphrase of the room. The browser combines both (PBKDF2-SHA-256 with 600,000 rounds, then HKDF) into a key that opens a copy of the master key, and into a proof for the server, which stores only its hash.

- A link works once, for 30 days, and is closed after ten wrong passphrases. It also ends when the admin who made it leaves, is suspended or stops being an admin.
- With the link alone, somebody has ten guesses.
- With the data of the server alone, nobody can even begin to guess, because the secret of the link is missing.
- With both the link and the data of the server, somebody can try passphrases without a limit. So send the passphrase on another way than the link, and do not use a common word.
- Whoever joins can read everything that was written before.

## Where the protection ends

**The program comes from the server.** The page is loaded from it every time it is opened. An operator who wants to, or somebody who has taken over the account, could deliver a changed page that gives the keys away. Encryption in a web page protects what is stored, against a look into the database, a leak or a subpoena for it. It does not protect against a server that attacks its own visitors. Whoever cannot trust the operator should [run the service themselves](self-hosting.md).

**Members can pass on what they read.** Everybody in a room has its key and can copy, photograph or export what is written. A suspended or former member cannot fetch anything any more, but keeps what they have already seen.

**Admins are trusted.** An admin can invite a member again and use the link themselves. They would then write under that member's name, while the real member is signed out everywhere. The conversation says that the member came back with a new invitation.

**The key of a room never changes.** Somebody who copied the key out of a browser with changed software, was suspended, and later gets hold of the data of the server, could read what was written after they left.

**Messages are not signed.** The server makes sure that members write only in their own name. A member who also controls the server could write in the name of another one.

**The server can leave things out.** It can hold back or delay messages, and show an earlier name, reaction or passphrase again. It cannot make up content.

**Notifications have a weak spot on Apple devices.** Normally the page's own program opens what was sealed and writes the notification. When it cannot run, Safari shows the title and a fixed text as they came from the server. Somebody who controls the server could put a text of their own there.

**Nobody can recover a room.** Somebody who loses all their passkeys needs a new invitation from an admin. If the only admin loses theirs, nobody can invite or manage any more. A second admin is the only precaution.

**Deleting is not immediate everywhere.** A deleted message, image or room is gone at once for everybody, but Cloudflare keeps the history of its storage for up to 30 days, to be able to restore it. What is in there is encrypted as described above. Notifications that have already arrived stay on the devices.

**An unlocked device is an open door.** Whoever can use an unlocked phone with an open room can read and write there, until somebody ends that entry pass.

## Inside a room, only the room

The page of a room runs only scripts from its own address, and talks only to its own address. There are no analytics, no fonts, no libraries from elsewhere. The fields for text ask the browser not to send what is typed to a spelling service. Links that members write open in a separate page that does not learn where it was opened from. If the operator has turned on Cloudflare Turnstile, its script runs on the page where rooms are created, and never in a room.

## What you should not do

- Do not host anything else below the domain of the service. See [Run it yourself](self-hosting.md#what-you-need).
- Do not send the invitation link and the passphrase in the same message.
- Do not leave a room with a single admin.
