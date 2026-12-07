# SpotSwap — neighborhood street-parking handoffs

SpotSwap takes the guesswork out of public street parking. Create an account,
add your vehicle, and join your neighborhood's list. When you're about to
leave a spot you say so — either by picking a leaving time or by switching on
**"warming up"** during the grace window (default 15 minutes) before you pull
out. Neighbors looking for parking see a live, soonest-first list of spots
about to open, **filtered to the ones their own vehicle will actually fit**.

It is a **Progressive Web App**: one codebase that runs in any desktop or
mobile browser and can be installed to a phone's home screen.

## Try it without installing anything

Open [`spotswap-standalone.html`](spotswap-standalone.html) in a browser. It
is the whole app in one file, with the server replaced by browser storage.
Open it in a second tab and sign in with a different email to be a second
neighbor, or use **Add a demo neighbor's spot** to try it alone. Sign-in codes
appear on screen there, since a file can't send email.

## How it works

**Accounts, without passwords.** Enter your email, get a 6-digit code, and
you're in; the first code for a new address creates the account. Then you set
a display name, a neighborhood code (for example `maplewood-north`) and your
vehicle.

**Vehicle size decides the match.** A parallel spot is about as long as the
car that just left it, so each spot is compared with your vehicle's length:

| Your vehicle is… | Shown as | Can you claim it? |
|---|---|---|
| the same length as the departing car, or shorter | ✓ Your car fits | Yes |
| longer by up to 0.4 m (about 1.3 ft) | Tight | Yes |
| longer than that | Too small | No — hidden by default |

Lengths come from a built-in table of about 95 common models
(`server/vehicles.js`). Spelling is forgiving ("chevy bolt", "F150 Lariat"),
and if your vehicle isn't listed you pick a size class instead: compact,
midsize, full-size or oversize.

**Announcing and claiming.**

- *Scheduled*: "I'm leaving at 5:40 PM".
- *Warming up*: one tap starts the grace-period countdown.
- An arriving driver taps **I'm heading there** to claim the spot, so the
  person leaving knows someone is coming.
- The feed updates live (about 100 ms, over Server-Sent Events, with a
  30-second poll as fallback).
- Every announcement deletes itself when it is completed, cancelled or
  expired. Locations are block-level text you type — never GPS.

## What is stored about users

Accounts mean the server keeps an email address, display name, neighborhood
and vehicle for each user. There are no passwords, parking locations are never
kept, and an account can be deleted from inside the app. The full breakdown —
what is stored, for how long, who can see it, and what a real deployment still
needs — is in [docs/DATA_AND_PRIVACY.md](docs/DATA_AND_PRIVACY.md).

## Running it

Only Node.js 18 or newer is required; there are no dependencies to install.

```bash
npm run dev     # http://localhost:3000, sign-in codes shown on screen
npm start       # same, but codes are only printed in the server console
npm test        # run the test suite
```

To use it from your phone, open your computer's LAN address on port 3000.

Sign-in needs to send email, and that part is deliberately pluggable so the
app stays dependency-free. Point `MAILER_MODULE` at a file that exports
`async function sendLoginCode(email, code)` and connect it to your email
provider. With `NODE_ENV=production` the server refuses sign-ins until a
mailer is configured, rather than writing codes to the log.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `GRACE_PERIOD_MINUTES` | `15` | Length of the "warming up" window |
| `SCHEDULED_TTL_MINUTES` | `240` | How far ahead a departure may be scheduled |
| `SPOT_MARGIN_M` | `0.4` | How much longer than the departing car a vehicle may be and still count as a tight fit |
| `MAILER_MODULE` | — | Path to a module that delivers sign-in codes |
| `DEV_SHOW_LOGIN_CODES` | off | Set to `1` to show codes in the browser; ignored in production |
| `NODE_ENV` | — | `production` requires `MAILER_MODULE` and disables on-screen codes |

The prototype keeps all data in memory, so **accounts are lost when the server
restarts**. See the privacy doc for what a real deployment needs.

## Tuning the two assumptions

Both numbers the matching depends on are guesses until there is real traffic,
and both are adjustable.

**The grace period** (`GRACE_PERIOD_MINUTES`). The server logs an anonymous
event for each step of an announcement's life (created, claimed, completed,
expired). If spots keep expiring unclaimed, the window is too short; if
claimers arrive to find the car long gone, it is too long. Until those logs
exist, `npm run simulate` sweeps window lengths over synthetic traffic and
reports claim rate, successful handoffs, give-ups and average wait:

```bash
npm run simulate -- --hours 12 --departures 20 --seekers 24 --seed 42
```

**The sizing margin** (`SPOT_MARGIN_M`). The same log records each
announcement's size class and each claim's fit, so the share of "tight" claims
that end in a completed handoff shows whether 0.4 m is too generous or too
strict.

## Repository layout

```
server/server.js              HTTP server: static files, JSON API, live stream
server/store.js               Accounts, sign-in, sessions, announcements (in memory)
server/vehicles.js            Vehicle length table and the fit rule
server/mailer.js              Pluggable delivery of sign-in codes
public/                       The app (plain HTML, CSS and JavaScript)
standalone/                   In-browser stand-in for the server, used by the demo
tools/build-standalone.js     Builds spotswap-standalone.html from the files above
tools/simulate.js             Grace-period experiment
test/                         Sizing, store, HTTP API and standalone-build tests
docs/DATA_AND_PRIVACY.md      What is stored and why
```

`spotswap-standalone.html` is generated. After changing anything in `public/`,
`standalone/` or `server/vehicles.js`, run `npm run build:standalone`; the
tests fail if the committed file is out of date.

## Known limits

- Vehicle length is per model, not per year or trim.
- Neighborhood codes are free text, so anyone can join any neighborhood.
- Data is in memory only.

## Roadmap

- A database for accounts
- Verified neighborhoods (opt-in coarse location) instead of codes
- Notifications when a spot that fits your vehicle opens up
- Completion-rate reputation
