# SpotSwap — neighborhood street-parking handoffs

SpotSwap takes the guesswork out of public street parking. Neighbors who are
about to leave a spot say so; neighbors who need one ask for one; and the app
connects them — but only when the spot is **big enough for the arriving car**,
**within the distance its driver will walk**, and **opening at about the time
they arrive**.

It is a **Progressive Web App**: one codebase that runs in any desktop or
mobile browser and can be installed to a phone's home screen. Places are shown
and chosen on a real street map.

## Try it without installing anything

Open [`spotswap-standalone.html`](spotswap-standalone.html) in a browser. It
is the whole app in one file, with browser storage standing in for the server.
The only thing it fetches from the internet is the map itself.

- Sign in with any email. The code appears on screen, since a file can't send
  email.
- Set your parking pin by tapping the map, by sharing your location, or with
  **Demo: use a sample location** if you would rather not say where you are.
- **On your own:** made-up neighbors play the other side, around wherever you
  put your pin. Ask for a spot and one offers theirs a few seconds later;
  announce yours and one takes it.
- **As two people:** open the file in a second tab, sign in with a different
  email, and switch the demo neighbors off under *Demo controls*.
- *Demo controls* can also act out a drive in from 30 minutes away with a
  pretend phone, to show what "Always" location access does.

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

**Your parking area decides which spots are close enough.** You drop a pin on
the map where you want to end up — tap the map, drag the pin, or use your
current location — and say how many blocks you'll walk from it (1–10). Spots
further away are left out of your list and never matched to you, unless you
tick **I don't mind walking**, which widens the search to about 40 blocks.

**Leaving a spot.** Say you're *warming up* (leaving in about 15 minutes) or
pick a time, and mark on the map where the car is. Neighbors see that place
only to about a block; the one person you are matched with sees exactly where
it is, along with any note you add ("outside the bakery").

**Finding a spot.** Tap **Find me a spot**. You can search around your saved
pin, around where you are right now, or around somewhere else you tap on the
map. While you're being connected you see an animated street grid; it is a
loading screen, drawn as a sketch and kept off the real map on purpose, because
invented cars on real streets would look like real information. Then either:

- you're **connected** to a neighbor's spot, and the map shows exactly where
  it is, or
- nothing suitable is open, and you're **in line**. People are served first
  come, first served, and each spot goes to the first person in line who can
  use it.

You can also still pick a spot from the list by hand; tapping a marker on the
map takes you to its card.

**Pro: ask before you arrive.** Say you're on your way and when you'll get
there — leaving work, say — and you're matched with a spot that opens up
around your arrival. You can also hold the request until you're 10, 15 or 20
minutes away, which is when neighbors who are warming up line up best. You can
type the arrival time in, estimate it once from where you are, or let it
follow your phone (see *Location*, next). In this prototype Pro is a free
switch with no billing behind it.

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

## Location

**Your location is read at the moment you ask for it, and not otherwise —
unless you have given standing permission.** There are two settings, under
*Location access* on the home screen:

| Setting | What the app does |
|---|---|
| **Only when I tap a location button** (the default) | Takes one reading when you tap *Use my current location*, *My car is where I am now*, *Near where I am right now* or *Estimate from where I am*. Nothing is read before or after. |
| **Always** | Also reads without a tap, in two cases: to put the pin where you are when you open *I'm leaving my spot*, and — while you have a request open on your way somewhere — to follow your phone so your arrival time stays current. |

Some things hold in both settings:

- **Sharing location is never required.** Every place can be set by tapping
  the map instead.
- A reading is used for what you tapped and then dropped. What gets saved is
  the place you chose to save — your pin, your car's position, where a search
  is centered — whether it came from a reading or from a tap.
- **While your phone is being followed, your position stays on the phone.**
  The app works out how many minutes away you are and sends only that number.
- Following stops as soon as that request is over — completed, cancelled or
  expired — and when you sign out.
- "Always" is remembered on that device, for that account. Someone else
  signing in on the same device starts at "only when I tap".
- The browser has its own permission prompt on top of all this, and the
  browser's answer wins.

Two limits come from being a web app. Browsers share location only with pages
loaded over HTTPS (or from `localhost`), and only while the page is open. So
"Always" keeps your arrival time current while SpotSwap is open on your phone;
if you close it, the last estimate simply counts down on the clock.

Who sees which places, and what is stored, is set out in
[docs/DATA_AND_PRIVACY.md](docs/DATA_AND_PRIVACY.md).

## What is stored about users

Accounts mean the server keeps an email address, display name, neighborhood,
vehicle, parking pin and Kudos for each user. There are no passwords, no
history of where anyone has been or parked, and an account can be deleted from
inside the app. The full breakdown — what is stored, for how long, who can see
it, and what a real deployment still needs — is in the privacy doc.

## Running it

Only Node.js 18 or newer is required; there are no dependencies to install.

```bash
npm run dev     # http://localhost:3000, sign-in codes shown on screen
npm start       # same, but codes are only printed in the server console
npm test        # run the test suite
```

To use it from your phone, open your computer's LAN address on port 3000.
Over plain `http` like that, the phone's browser will not share its location,
so set places by tapping the map; the location buttons need HTTPS.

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
| `MAP_STYLE_URL` | OpenFreeMap's "liberty" style | The map: a MapLibre vector style. `off` to use image tiles only |
| `MAP_TILE_URL` | OpenStreetMap's tile server | Image tiles to fall back on, as a `{z}/{x}/{y}` URL. `off` for none |
| `MAP_ATTRIBUTION` | © OpenStreetMap contributors | The credit shown on the image tiles; HTML |
| `MAP_TILE_MAX_ZOOM` | `19` | The deepest zoom level `MAP_TILE_URL` serves |
| `MAP_START` | `20,0,1.2` (the whole world) | Where the map opens before a pin exists, as `lat,lng,zoom` |

The prototype keeps all data in memory, so **accounts are lost when the server
restarts**. See the privacy doc for what a real deployment needs.

## The map

The map is drawn by [MapLibre GL JS](https://maplibre.org), which is copied
into `public/vendor/` so there is still nothing to install and no CDN. It
shows OpenStreetMap's map data, and where that is fetched from is
configuration:

- **First choice: [OpenFreeMap](https://openfreemap.org)'s vector map.** It
  needs no key and no account, and it answers any page that asks — including
  the single-file demo opened straight from disk.
- **Fallback: image tiles from OpenStreetMap's own server**, used if the
  first choice can't be loaded. That server only answers pages that say which
  website they are on, and a file opened from disk has no website to name; it
  gets a picture reading "Access blocked" in place of every piece of the map.
  So the app uses this fallback from a web address and never from a file.
- **If neither can be used**, the map says so, offers to try again, and
  carries on as a blank surface. Every pin and distance is a real coordinate
  either way.

Neither default is a decision for an app with real traffic. OpenFreeMap is a
free public service paid for by donations, and OpenStreetMap's tile server
runs on donated resources under a
[usage policy](https://operations.osmfoundation.org/policies/tiles/) that
rules out heavy use. Before real users, point `MAP_STYLE_URL` at a provider
you have an arrangement with, or at a map you host yourself.

Whoever serves the map sees which areas are looked at, and from which IP
address. They are not sent anything about accounts, pins or spots.

## The numbers behind the matching

All of these are first guesses, set in one place (`DEFAULT_CONFIG` in
`server/core.js`, and `METERS_PER_BLOCK` in `server/geo.js`), and meant to be
tuned from real use.

| Rule | Value |
|---|---|
| "Warming up" window | 15 minutes |
| Longest a taker is asked to wait for the car to leave | 20 minutes |
| Longest a spot may sit empty before its taker arrives | 5 minutes |
| How long a request keeps looking | 45 minutes past the arrival time |
| How long a matched swap waits to be confirmed | 15 minutes past the leaving time |
| Furthest-ahead pre-arrival request | 90 minutes |
| One "block" | 80 m in a straight line, about a minute's walk |
| "I don't mind walking" reaches | 40 blocks (about 3 km, or 2 miles) |
| Driving speed assumed when estimating an arrival time | 270 m of straight-line distance per minute (about 16 km/h, 10 mph) |
| How precisely other people's spots are shown | 3 decimal places of latitude and longitude — to roughly 100 m |

When several spots suit a request, the one with the lowest score wins: one
point per block of walking, half a point per minute of waiting (or of the spot
sitting empty), and two points for a tight fit.

The server logs an anonymous event at each step of an announcement's life
(created, claimed, completed, lost, expired…), including size class, fit,
distance in blocks and whether the swap was a reroute — and no positions.
Those logs are what the numbers above should be tuned against. Until they
exist, `npm run simulate` sweeps grace-period lengths over synthetic traffic:

```bash
npm run simulate -- --hours 12 --departures 20 --seekers 24 --seed 42
```

## Repository layout

```
server/core.js                The rules: accounts, announcements, requests, matching, Kudos
server/api.js                 The JSON API, independent of how requests arrive
server/geo.js                 Real-world positions: distance, direction, rounding to a block
server/vehicles.js            Vehicle length table and the fit rule
server/store.js               The server's copy of the rules, with real cryptography
server/server.js              HTTP: static files, the API, the live-update stream
server/mailer.js              Pluggable delivery of sign-in codes
public/                       The app (plain HTML, CSS and JavaScript)
public/spotmap.js             The real map: pins, walking radius, spots, the matched spot
public/connecting.js          The "connecting" illustration
public/vendor/maplibre-gl/    The map library, unmodified
standalone/                   Browser storage in place of the server, plus demo neighbors
tools/build-standalone.js     Builds spotswap-standalone.html from the files above
tools/simulate.js             Grace-period experiment
test/                         Sizing, geometry, accounts, matching, HTTP API and build tests
docs/DATA_AND_PRIVACY.md      What is stored and why
```

`core.js`, `api.js`, `geo.js` and `vehicles.js` use no Node APIs, so the
standalone file runs those same four files in the browser — the demo follows
exactly the rules the server does. `spotswap-standalone.html` is generated:
after changing anything in `public/`, `standalone/` or those four files, run
`npm run build:standalone`. The tests fail if the committed file is out of date.

## Known limits

- **Distances are straight lines.** A "block" is 80 m everywhere, and walking
  distance is measured as the crow flies, not along streets.
- **Arrival estimates are rough**: straight-line distance at a fixed speed,
  with no routing and no traffic.
- **There is no address search.** Places are set by tapping the map, dragging
  the pin, or sharing your location.
- **Following your location needs the app open.** A web app cannot read
  location in the background; that would take a native app.
- **The default map hosts are for trying things out**, as described above.
  OpenFreeMap itself has not been reachable from the environment this was
  developed in; the vector-map path is tested there against a stand-in host of
  the same shape, from a web address and from a file.
- **Kudos rest on trust.** Either person can confirm a swap, so two people —
  or one person with two accounts — could award themselves Kudos. Before
  Kudos are used for anything that matters they need a stronger check, such as
  both people confirming.
- **Pro has no billing.**
- Vehicle length is per model, not per year or trim.
- Neighborhood codes are free text, so anyone can join any neighborhood. Only
  spots within about 40 blocks of your pin are ever shown to you, so the same
  code used in two different places does not mix them up.
- Data is in memory only.

## Roadmap

- Address search, and walking distance along streets
- A native wrapper, for arrival times that keep updating with the app closed
- Notifications when you are connected or rerouted while the app is closed
- A database for accounts
- Verified neighborhoods instead of codes
- A sturdier basis for Kudos
