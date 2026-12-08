# Hosting SpotSwap

## The short answer

Put it on a small **managed container host** — [Railway](https://railway.com)
if you want the fewest steps, [Fly.io](https://fly.io) if you want the lowest
bill. Either is a few dollars a month, gives you HTTPS and a web address, and
leaves you no operating system to look after.

A server you rent and reach over SSH also works and costs about the same, but
then you are its administrator: updates, certificates, firewall, backups. AWS
in its full form is far more machinery than this needs; its simple product,
Lightsail, is just another rented server.

## Why those, and not something "serverless"

The server is one small program with three needs, and they decide everything:

- **It has to be running all the time.** It holds everyone's live matches in
  memory and keeps a connection open to each phone to push updates.
- **There has to be exactly one of it.** Two copies would each see half of
  the neighborhood.
- **It needs one small disk that survives restarts,** for the accounts.

That rules out anything that runs code only while a request is in progress, or
that sleeps when idle and wakes on demand: function platforms, "scale to
zero" containers, and free tiers that sleep. It fits any host that will run
one container, keep it up, and attach a disk.

## The options

Prices are what each provider published when this was written (December
2026). Check them before you commit.

| Option | About, per month | What you look after | Fits? |
|---|---|---|---|
| **Railway** | $5 (the Hobby plan, which includes $5 of usage; this app should stay inside it) | Settings only. Deploys from the GitHub repository. | Yes — the easiest |
| **Fly.io** | About $2.50 (a 256 MB machine at $2.19, plus a 1 GB disk at $0.15) | Settings, through a command-line tool | Yes — the cheapest managed |
| **Render** | $7 (Starter) plus $0.25 per GB of disk | Settings only | Yes. Its free tier does not fit: it sleeps, and has no disk |
| **A rented server** — DigitalOcean from $4, AWS Lightsail from $5, Hetzner about €5.50–6 | The price of the server | Everything: system updates, HTTPS certificates, firewall, backups, deploys | Yes, if you want the control |
| **AWS proper** (EC2 or containers behind a load balancer) | $20 and up | A great deal | More than this needs |
| **Function platforms** and anything that scales to zero | — | — | No, for the reasons above |

## What the server needs to be told

All configuration is through environment variables — on a host, its
"variables" or "secrets" page.

**Needed before real people use it**

| Variable | What it is |
|---|---|
| `MAILER_MODULE` | How sign-in codes are emailed. `server/adapters/email-resend.js` is included; it also needs `RESEND_API_KEY` and `MAIL_FROM`. Without a mailer nobody can sign in. |
| `OPERATOR_NAME`, `SUPPORT_EMAIL` | Who runs the service. Shown on the terms, privacy and account-deletion pages. |
| `ADMIN_TOKEN` | Your key to the reports and suspension routes (below). At least 32 characters; make it long and random. |
| `SECRET_KEY` | Keys the hashes of sessions and codes. At least 32 random characters. Optional — without it a key file is kept next to the data — but better, because it keeps the key apart from the data. |

**Set for you by the included files**

| Variable | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Turns off on-screen codes and anything else meant for development. Set in the `Dockerfile`. |
| `DATA_FILE` | `/data/spotswap.json` | Where accounts are kept. Set in the `Dockerfile`; **the host has to attach a disk at `/data`**, or the file is lost on every redeploy. The server warns in its log if it is. |
| `TRUST_PROXY` | `1` | Tells the server there is one proxy in front of it, which is how it learns each visitor's address and that they arrived over HTTPS. Defaults to 1 on Railway, Fly.io and Render; set it yourself behind any other proxy. |

**Optional**

| Variable | What it is |
|---|---|
| `SMS_MODULE` | Turns on signing in with a mobile number. `server/adapters/sms-twilio.js` is included; it needs `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM` or `TWILIO_MESSAGING_SERVICE_SID`. See *Text messages* below before turning it on. |
| `SMS_HOURLY_CAP` | The most texts the server will send in an hour, whoever asks. Default 100. |
| `PHONE_DEFAULT_COUNTRY_CODE` | The country assumed for a number typed without one. Default `1`. |
| `REVIEW_LOGIN`, `REVIEW_CODE` | An account that signs in with a fixed 6-digit code, for app-store reviewers. See `GOOGLE_PLAY.md`. |
| `ANDROID_PACKAGE_NAME`, `ANDROID_SHA256_FINGERPRINTS` | Ties the Android app to this site. See `GOOGLE_PLAY.md`. |
| `RATE_LIMIT_CODES`, `RATE_LIMIT_GUESSES`, `RATE_LIMIT_API` | Requests allowed per network address: code requests (10) and code entries (30) per 15 minutes, and everything (3000) per 5 minutes. |
| `MAP_*`, `GRACE_PERIOD_MINUTES`, … | See the README. |

## Railway

1. Sign up, create a project, and choose to deploy from a GitHub repository.
   Pick this one. Railway finds the `Dockerfile`; `railway.json` tells it
   where the health check is.
2. Add a **volume** to the service, mounted at `/data`.
3. On the service's variables page, add the four "needed" variables above and
   whatever the mailer needs.
4. In the service's networking settings, generate a public address, or attach
   your own domain.
5. Open the deploy log. You should see `Data is kept in /data/spotswap.json`
   and no line starting `WARNING`.

## Fly.io

`fly.toml` in this repository holds the settings: the disk, the health check,
and "always exactly one".

```bash
fly auth signup                 # or: fly auth login
fly launch --no-deploy          # reads fly.toml; asks for a name and a region
fly secrets set \
  MAILER_MODULE=server/adapters/email-resend.js RESEND_API_KEY=... \
  MAIL_FROM="SpotSwap <signin@your-domain>" \
  OPERATOR_NAME="..." SUPPORT_EMAIL=... ADMIN_TOKEN=... SECRET_KEY=...
fly deploy                      # the first deploy creates the disk
fly logs                        # look for the startup lines
fly certs add your-domain       # optional: your own address
```

## A server over SSH

With Docker on the server:

```bash
docker build -t spotswap .
docker run -d --name spotswap --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v spotswap-data:/data \
  --env-file spotswap.env -e TRUST_PROXY=1 spotswap
```

`spotswap.env` holds the variables, one `NAME=value` per line; keep it
readable only by you. The app then answers on the server itself, on port 3000,
over plain HTTP. Put a web server in front to provide HTTPS — with
[Caddy](https://caddyserver.com), which fetches and renews the certificate by
itself, the whole configuration is:

```
your-domain {
    reverse_proxy 127.0.0.1:3000
}
```

Open only ports 80 and 443 to the internet.

## Email

Sign-in is a code sent by email, so there has to be a service that sends
email. The included adapter uses [Resend](https://resend.com): create an
account, verify a domain you own (it gives you DNS records to add), create an
API key, and set the three variables. Any other provider works too: write a
file exporting `async function sendLoginCode(email, code)` and point
`MAILER_MODULE` at it.

## Text messages

Signing in with a mobile number is off until `SMS_MODULE` is set. Before
turning it on, know that:

- **Every text costs money** — under a cent each to US numbers, plus carrier
  fees, at Twilio's published rates — where email is effectively free.
- **US carriers require registration first.** To text US numbers from an
  ordinary number, the sender has to be registered for app-to-person
  messaging ("A2P 10DLC"), or be a verified toll-free number. It is done in
  the provider's console and takes days, so start early.
- **Sign-in forms get abused to send texts** to numbers that earn the abuser
  money. The limits here — per number, per network address, and the overall
  hourly cap — are what keep that from becoming a bill. Leave them on.

## Looking after it

**Backups.** Everything is in `/data/spotswap.json`. Use your host's disk
snapshots, or copy that file somewhere safe on a schedule. It holds personal
data; treat copies accordingly. If you rely on the key file rather than
`SECRET_KEY`, back up `/data/spotswap.json.key` with it.

**Reports.** People can report each other; someone has to read the reports.
With `ADMIN_TOKEN` set:

```bash
A="Authorization: Bearer $ADMIN_TOKEN"; S=https://your-domain

curl -H "$A" $S/api/admin/reports                       # everything reported, newest first
curl -X DELETE -H "$A" $S/api/admin/spots/SPOT_ID       # take one announcement down
curl -X POST -H "$A" -H 'Content-Type: application/json' \
     -d '{"reason":"abusive notes"}' $S/api/admin/users/USER_ID/suspend
curl -X POST -H "$A" $S/api/admin/users/USER_ID/unsuspend
curl -X POST -H "$A" -H 'Content-Type: application/json' \
     -d '{"resolution":"suspended"}' $S/api/admin/reports/REPORT_ID/resolve
```

Each report names the account it is about and the one that made it, what was
wrong, and what was on screen at the time. A suspended account can sign in,
see that it is suspended, and delete itself — nothing else — and stays
suspended if it is deleted and re-created with the same email or number.

**Updates.** Deploying a new version restarts the server. It finishes what
it is doing, writes everything to disk and exits; people's apps reconnect by
themselves a few seconds later, still signed in.

**Is it up?** `GET /healthz` answers `{"ok":true}`.

## How far this goes

Accounts are kept in one file, rewritten whole after each change, by one
process. That is deliberately simple and is fine for a few neighborhoods —
thousands of accounts. It is the wrong tool when you need more than one
server, when the file is large enough that rewriting it is slow, or when money
is involved (see `PAID_TIER_AND_PRIVATE_SPOTS.md`). The step after it is a
database such as Postgres, which most of these hosts will also run for you.

## What has and hasn't been tried

- **Tried here:** the container image was built and run with Docker. An
  account created in one container was still signed in after that container
  was stopped and a new one started on the same disk; it shut down cleanly
  when asked; its health check passed; and with no disk attached it said so.
- **Not tried here:** an actual deployment to Railway, Fly.io or a rented
  server, which needs an account with them. `railway.json`, `fly.toml` and the
  Caddy lines are written from each product's documentation.
- **The email and text adapters** send what each provider documents, checked
  against stand-ins for the providers. They have not been run against the
  real services.
