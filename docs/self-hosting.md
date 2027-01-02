# Run it yourself

Everything runs on Cloudflare: one Worker, one D1 database, and one Durable Object for each room. There is no server to maintain.

## What you need

- A Cloudflare account. The free plan is enough to start with. It allows 5 GB of storage for all rooms together, and a room uses up to 50 MB at first and up to 500 MB later. See [what it costs](#what-it-costs).
- A domain whose DNS is managed by Cloudflare. Use the domain itself (`example.com`), not a name below it: every room gets its own subdomain, and the free certificate covers `*.example.com` but not `*.chat.example.com`.
- Node.js 24 and pnpm 10.

**Choose the domain for good.** Passkeys are bound to it. After a change, nobody can enter any room, and nothing can bring the rooms back.

**Use the domain for nothing else.** A browser lets every page below the domain ask for the passkeys of all rooms. A page that somebody else controls, on any subdomain, could try to get them.

## Set up the domain

In the Cloudflare dashboard, for the domain:

1. Under **DNS**, add a record of the type `AAAA` with the name `*`, the address `100::` and the proxy turned on. It makes the subdomains of the rooms reach Cloudflare. The record of the domain itself is created by the deployment.
2. Under **SSL/TLS → Edge Certificates**, turn on **Always Use HTTPS** and set the minimum TLS version to 1.2.
3. Turn off everything that changes pages or adds scripts to them: Web Analytics (it may be on without you having done anything), Rocket Loader, Email Address Obfuscation and Zaraz. A script inside a room could read what is written there. The pages forbid scripts from elsewhere, but not the ones that Cloudflare serves from your own domain.

## Deploy from your computer

```sh
git clone https://github.com/announcing-app/messaging.git
cd messaging
pnpm install
pnpm exec cf auth login
```

Then, with your domain:

```sh
export BASE_DOMAIN=example.com
pnpm exec cf build --mode production
node scripts/migrate-remote-d1.mjs messaging
pnpm exec cf deploy --prebuilt
```

The second command creates the database `messaging` the first time, and brings it up to date after that. Set `D1_LOCATION_HINT` to `wnam`, `enam`, `weur`, `eeur`, `apac` or `oc` to choose where it is created.

Open `https://example.com` and create a room. Right after the first deployment it can take a few minutes until the certificate is ready.

## Before you tell others

Everybody who knows the domain can create rooms, up to 100 a day in total and 10 a day from one network. [Operating the service](operating.md) describes how to change that, how to add Cloudflare Turnstile, and how to be told when the limit is reached. To keep the service to yourself and people you know:

```sh
BASE_DOMAIN=example.com pnpm operator --mode production creation code
BASE_DOMAIN=example.com pnpm operator --mode production code --note "for my family"
```

## Deploy from GitHub

The workflow **Deploy to production** builds and deploys the branch `main`. It runs only when somebody starts it, and only for a commit that has passed the workflow **Release check**. In a fork of this repository:

1. Create an API token in the Cloudflare dashboard. For your account it needs **Workers Scripts: Edit**, **D1: Edit** and **Account Settings: Read**, and for the domain **Workers Routes: Edit** and **Zone: Read**.
2. In the settings of the repository, create the environment `production` and allow only the branch `main` to use it.
3. Add the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to that environment, and the variable `PRODUCTION_BASE_DOMAIN` to the repository. The variable `D1_LOCATION_HINT` is optional.
4. In the **Actions** tab, start **Release check** on the branch `main`. Once it has passed, start **Deploy to production**.

The release check runs all tests on a local server. It can also deploy to a second installation, and test there what only a real environment can show. That needs an environment `staging` with two secrets of the same names, and the variable `STAGING_BASE_DOMAIN` in the repository.

- Use a separate domain for it, never a subdomain of the real one.
- Use a separate Cloudflare account. The permissions of a token apply to all Workers and databases of an account, so the token of the staging environment could otherwise replace the real service.

## Update

Get the new version, run `pnpm install`, and run the three commands from [above](#deploy-from-your-computer) again, in the same order. A room brings its own storage up to date the next time it is used. Going back to an older version is not supported.

## What it costs

On the free plan, the service stops answering when a daily limit is reached, and goes on at midnight UTC. Nothing is lost. On the paid plan, usage beyond what is included is billed. Rooms sleep while nobody does anything in them, also when they are open on a screen, so most of the cost is storage. As a rule of thumb, a message writes eight rows to the database of its room, and one more for every member who reads it and every device that is notified. The free plan allows 100,000 a day for all rooms together, which is about 6,000 messages in rooms of five people. Cloudflare can set a [spending limit for Durable Objects](https://developers.cloudflare.com/durable-objects/platform/spend-management/). The prices are listed for [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/).

## Variations

- **A name below your domain**, such as `chat.example.com`: set `ZONE_NAME=example.com` in addition to `BASE_DOMAIN=chat.example.com`, name the DNS record `*.chat`, and order a certificate for `*.chat.example.com`, which is not part of the free plan. Everything else below `chat.example.com` has to stay empty.
- **Other push services**: the Worker sends notifications only to the services listed as `PUSH_HOSTS` in `cloudflare.config.ts`. They cover Safari, Chrome, Edge and Firefox.
