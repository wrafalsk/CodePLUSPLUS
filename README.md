# SpotSwap — neighborhood street-parking handoffs

SpotSwap takes the guesswork out of public street parking. Neighbors who are
about to leave a spot say so; neighbors who need one ask for one; and the app
connects them — but only when the spot is **big enough for the arriving car**,
**within the distance its driver will walk**, and **opening at about the time
they arrive**.

It is a **Progressive Web App**: one codebase that runs in any desktop or
mobile browser and can be installed to a phone's home screen.

## Try it without installing anything

Open [`spotswap-standalone.html`](spotswap-standalone.html) in a browser. It
is the whole app in one file, with browser storage standing in for the server.

- Sign in with any email. The code appears on screen, since a file can't send
  email.
- **On your own:** made-up neighbors play the other side. Ask for a spot and
  one offers theirs a few seconds later; announce yours and one takes it.
- **As two people:** open the file in a second tab, sign in with a different
  email, and switch the demo neighbors off under *Demo controls*.

## How it works

**Accounts, without passwords.** Enter your email, get a 6-digit code, and
you're in; the first code for a new address creates the account.

**Your vehicle decides which spots fit.** A parallel spot is about as long as
the car that just left it, so each spot is compared with your vehicle's length:

| Your vehicle is… | Shown as | Can you take it? |
|---|---|---|
| the same length as the departing car, or shorter | ✓ Your car fits | Yes |
| longer by up to 0.4 m (about 1.3 ft) | Tight | Yes |
| longer than that | Too small | No |

Lengths come from a built-in table of 95 common models. If yours isn't listed
you pick a size class instead.

**Your parking area decides which spots are close enough.** You drop a pin
where you want to end up and say how many blocks you'll walk from it (1–10).
Spots further away are left out of your list and never matched to you — unless
you tick **I don't mind walking**.

**Leaving a spot.** Say you're *warming up* (leaving in about 15 minutes) or
pick a time, and mark where the car is. The location neighbors see is the
block — "6th St between Hazel & Maple Ave" — plus any note you add.

**Finding a spot.** Tap **Find me a spot**. You can search around your saved
pin or somewhere else for this trip. While you're being connected you see an
animated street map; it is a loading screen, and the cars on it are
illustration, not real drivers. Then either:

- you're **connected** to a neighbor's spot, or
- nothing suitable is open, and you're **in line**. People are served first
  come, first served, and each spot goes to the first person in line who can
  use it.

You can also still pick a spot from the list by hand.

**Pro: ask before you arrive.** Say you're on your way and when you'll get
there — leaving work, say — and you're matched with a spot that opens up
around your arrival. You can also hold the request until you're 10, 15 or 20
minutes away, which is when neighbors who are warming up line up best. In this
prototype Pro is a free switch with no billing behind it, and you enter your
arrival time yourself; the finished app would read it from your phone.

**Swaps and Kudos.** When the handoff happens, either person confirms it —
the leaver taps *Handoff done* or the taker taps *I'm parked* — and both earn
one Kudos. Kudos show next to a neighbor's name.

**When someone else takes the spot.** If a driver who isn't on the app, or a
SpotSwap driver other than the one you were matched with, gets into the spot
first, the leaver taps *Someone else took it* and cancels the swap. Then:

- nobody earns Kudos for that swap;
- the taker is told straight away;
- the taker is routed to the next spot that suits them if there is one, and
  otherwise goes to the front of the line, ahead of people who had been
  waiting longer.

The taker can report the same thing from their side, and the same protection
applies if the leaver simply changes their mind.

## What is stored about users

Accounts mean the server keeps an email address, display name, neighborhood,
vehicle, parking pin and Kudos for each user. There are no passwords, nothing
records where anyone has parked, and an account can be deleted from inside the
app. The full breakdown — what is stored, for how long, who can see it, and
what a real deployment still needs — is in
[docs/DATA_AND_PRIVACY.md](docs/DATA_AND_PRIVACY.md).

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

## The numbers behind the matching

All of these are first guesses, set in one place (`DEFAULT_CONFIG` in
`server/core.js`), and meant to be tuned from real use.

| Rule | Value |
|---|---|
| "Warming up" window | 15 minutes |
| Longest a taker is asked to wait for the car to leave | 20 minutes |
| Longest a spot may sit empty before its taker arrives | 5 minutes |
| How long a request keeps looking | 45 minutes past the arrival time |
| How long a matched swap waits to be confirmed | 15 minutes past the leaving time |
| Furthest-ahead pre-arrival request | 90 minutes |

When several spots suit a request, the one with the lowest score wins: one
point per block of walking, half a point per minute of waiting (or of the spot
sitting empty), and two points for a tight fit.

The server logs an anonymous event at each step of an announcement's life
(created, claimed, completed, lost, expired…), including size class, fit,
distance and whether the swap was a reroute. Those logs are what the numbers
above should be tuned against. Until they exist, `npm run simulate` sweeps
grace-period lengths over synthetic traffic:

```bash
npm run simulate -- --hours 12 --departures 20 --seekers 24 --seed 42
```

## Repository layout

```
server/core.js                The rules: accounts, announcements, requests, matching, Kudos
server/api.js                 The JSON API, independent of how requests arrive
server/grid.js                The neighborhood map: positions, block names, walking distance
server/vehicles.js            Vehicle length table and the fit rule
server/store.js               The server's copy of the rules, with real cryptography
server/server.js              HTTP: static files, the API, the live-update stream
server/mailer.js              Pluggable delivery of sign-in codes
public/                       The app (plain HTML, CSS and JavaScript)
public/gridmap.js             The map: pin picker and the connecting animation
standalone/                   Browser storage in place of the server, plus demo neighbors
tools/build-standalone.js     Builds spotswap-standalone.html from the files above
tools/simulate.js             Grace-period experiment
test/                         Sizing, map, accounts, matching, HTTP API and build tests
docs/DATA_AND_PRIVACY.md      What is stored and why
```

`core.js`, `api.js`, `grid.js` and `vehicles.js` use no Node APIs, so the
standalone file runs those same four files in the browser — the demo follows
exactly the rules the server does. `spotswap-standalone.html` is generated:
after changing anything in `public/`, `standalone/` or those four files, run
`npm run build:standalone`. The tests fail if the committed file is out of date.

## Known limits

- **The map is a sketch.** Every neighborhood is drawn as the same 10-by-10
  grid of blocks, and you place pins by tapping it. It is not a street map and
  uses no GPS. Real maps need a map provider and a decision about collecting
  location; see the privacy doc.
- **Arrival times are typed in**, not measured, for the same reason.
- **Kudos rest on trust.** Either person can confirm a swap, so two people —
  or one person with two accounts — could award themselves Kudos. Before
  Kudos are used for anything that matters they need a stronger check, such as
  both people confirming.
- **Pro has no billing.**
- Vehicle length is per model, not per year or trim.
- Neighborhood codes are free text, so anyone can join any neighborhood.
- Data is in memory only.

## Roadmap

- Real maps and, with consent, phone location for pins and arrival times
- A database for accounts
- Notifications when you are connected or rerouted while the app is closed
- Verified neighborhoods instead of codes
- A sturdier basis for Kudos
