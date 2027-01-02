---
name: device-check
description: Prepare a short manual check on real devices and record the results. Use only when the repository owner asks for a device check, 実機チェック, or what to test on a phone. Never schedule one or wait for one.
---

# Device check

Real devices are needed only for what automation cannot cover: real passkey stores (iCloud Keychain, Google Password Manager, Samsung Pass, Microsoft Password Manager), the iOS home screen app, real push delivery, and links opened from LINE.

A device check is optional and happens only when the repository owner asks for one. No milestone depends on it, and work never waits for the results.

While `planning/` exists, it is the source for scope and the place for results:

- `planning/plan.md` lists what automation cannot cover.
- `planning/decisions.md` lists supported environments, what earlier device tests found, and open points that only a device can settle ("実機で未確認の点").
- `planning/progress.md` has the results ("実機で試した結果").

## Prepare

1. Make sure that staging runs the version to be looked at. A push does not deploy it: start the workflow `Release check` on `main`, or on `dev` for something that is not merged yet, and wait until it has passed.
2. Decide what to check. Take what the owner asked about, add any open point from the decisions that the current code can settle, and drop anything the automated tests already prove.
3. Write the steps in Japanese, for the repository owner to follow on their own devices. Keep the whole check to about five minutes.
   - Group steps by device: iPhone (Safari, then the home screen app), Galaxy, Windows.
   - Each step is one action and one expected result, and names the passkey store to choose when the device offers several.
   - Give the full staging URL for every page to open.
   - Number the steps so that results can refer to them.
   - Say what to note when something differs: the device, OS version, browser, passkey store, and the text on screen.

## Record

After the owner reports back, add rows to the results table in `planning/progress.md`, in Japanese: date, device and OS version, browser and passkey store, step, result, notes.

If a result contradicts a decision, do not change the design on the spot. Describe the difference, add it to the record, and ask how to proceed.
