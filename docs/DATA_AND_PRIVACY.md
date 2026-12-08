# What SpotSwap stores, and where

**User information is stored on the server.** Accounts are what make the
matching trustworthy: one stable vehicle per person, so a spot is only offered
to cars that fit it; a saved place to park, so it is only offered to people
who will walk that far; and Kudos, so there is some record of who follows
through. The cost is that the service holds an email address or mobile number
and a parking pin per user, which are personal data and have to be treated
that way.

The design keeps that cost as small as it can be: **the account is the only
thing that persists, there are no passwords to steal, the app reads your
location only when you ask it to unless you have said otherwise, nothing keeps
a history of where anyone has been, and everything about a swap deletes itself
when it ends.**

## What is stored

| Data | Where | How long | Who can see it |
|---|---|---|---|
| Email address or mobile number — whichever the account signs in with | Server (account) | Until the account is deleted | Only its owner |
| When the terms were accepted, and which version | Server (account) | Until the account is deleted | Only its owner |
| Display name | Server (account) | Until changed or deleted | Neighbors, on that user's announcements; and their swap buddy |
| Kudos (count of completed swaps) | Server (account) | Until the account is deleted | Neighbors, next to the display name |
| Vehicle: make, model, color, length, size class | Server (account) | Until changed or deleted | Neighbors, on that user's announcements |
| Neighborhood code | Server (account) | Until changed or deleted | Nobody; it decides which list you are on |
| Parking pin (a map position), walking radius, "I don't mind walking" | Server (account) | Until changed or deleted | **Only its owner** |
| Pro switch | Server (account) | Until changed | Only its owner |
| Sign-in code | Server, as a keyed hash only | 10 minutes, single use | Nobody (delivered by email) |
| Session token | Server as a keyed hash; the token itself on the user's device | 30 days, or until sign-out | Nobody |
| Announcement: leaving time, vehicle label and size | Server | Until completed, cancelled, lost or expired — minutes | Neighbors with a pin nearby |
| Announcement: where the car is, and the optional note | Server | Same | **Exactly: the leaver and the one person matched with the spot.** Everyone else gets the position rounded to about a block, and no note |
| Request for a spot: where to search, how far, arrival time | Server | Until matched and finished, cancelled, or 45 minutes past the arrival time | Only its owner — except that, once matched, the leaver is shown when to expect them |
| Who is taking a spot | Server | Same lifetime as the swap | Only the two people in that swap; others just see the spot is taken |
| The latest notice ("your spot was taken…") | Server | Until dismissed, or replaced by a newer one | Only its recipient |
| Who you have blocked | Server (account) | Until you unblock them, or either account is deleted | Only you; the person blocked is not told |
| Who you last swapped with | Server (account) | 24 hours | Only you |
| A report about someone: what was wrong, any details given, and what was on screen (their name, car, and the note if the reporter could see it) | Server | Until 90 days after the operator has dealt with it | Only the operator |
| A marker that an email or number belongs to a suspended account | Server, as a keyed hash only | Until the suspension is lifted | Nobody |
| How many requests each network address has made | Server memory only | 5 to 15 minutes | Nobody |
| Location access setting ("only when I tap" or "Always") | Device only, per account | Until changed, or the account is deleted | Nobody |
| Where the map was last looking | Device only | Until sign-out | Nobody |
| "Hide spots too small" preference | Device only | Until cleared | Nobody |

Anonymous lifecycle events — an announcement created, claimed, completed,
lost or expired, with neighborhood, size class, fit, distance in blocks and
timings — are logged for tuning the matching rules. They carry no account id,
email, name or position.

## Places: real ones, and who sees them

This matters most, so it is worth being exact about.

**Places in SpotSwap are real map positions.** There are three kinds, and each
is stored as a latitude and longitude, precise to about a meter:

| Place | Set by | Kept | Seen by |
|---|---|---|---|
| **Your parking pin** — where you want to end up | You, on the map | With your account, until you move it or delete the account | You |
| **Where a departing car is** | The leaver, on the map | With the announcement, for minutes | The leaver and the matched taker, exactly; other neighbors, to about a block |
| **Where a request is searching** — your pin, where you are, or a place you tap | The taker | With the request, until it is over | The taker |

What follows from that:

- **Nobody but you sees your pin.** It is the closest thing here to a home
  address, and it is used only to measure distance for you. It does not have
  to be your door: the corner works just as well.
- **Other people's spots are shown to about a block.** The position sent to
  anyone who is not part of the swap is rounded to three decimal places of
  latitude and longitude — to roughly 100 m — and drawn as a zone, not a point.
  The distance and direction they see are worked out from that same rounded
  position, so nothing more precise leaks out through them. The leaver's note
  can say exactly where the car is, so it travels with the exact position.
- **The matched taker gets the exact position and the note.** They have to
  find the car.
- **The leaver learns little about the taker**: their display name, their
  Kudos, and when to expect them. Not where they are, where they are coming
  from, or where their pin is.
- **There is no history.** A car's position is deleted with its announcement,
  and a search's center with its request. Nothing records where a user has
  parked, looked or been.

Two things that this does *not* protect against, stated plainly:

- **Rounding is not secrecy.** Anyone nearby whose car fits can take a spot,
  and is then shown exactly where it is — that is what the app is for. Rounding
  stops positions being collected by people who are merely watching the list.
- **An announcement says a named neighbor's car is about to leave an area.**
  It is visible to anyone who has joined that neighborhood and put a pin
  within about 40 blocks, and until neighborhoods are verified, anyone can do
  that. This is the same thing a person standing on the street would see, but
  it reaches further. Display names are whatever the user types, and need not
  be real names.

## When your device's location is read

**Once, at the moment you ask — unless you have given standing permission.**
The setting is under *Location access* on the home screen.

**"Only when I tap a location button"** is the default. A single fresh reading
is taken when you tap one of these, and at no other time:

- *Use my current location*, when setting your pin;
- *My car is where I am now*, when announcing a spot;
- *Near where I am right now*, when asking for a spot;
- *Estimate from where I am*, when saying how far away you are.

**"Always"** is standing permission. With it, the app also reads your location
without a tap, in exactly two cases:

- when you open *I'm leaving my spot*, to start the pin where you are;
- while you have a request open that you made on your way somewhere, to
  **follow** your phone and keep your arrival time current. Following stops
  as soon as that request is over, and when you sign out.

What happens to a reading:

- **It is used for the thing you tapped and then dropped.** A reading moves a
  pin on your screen. It reaches the server only as part of what you then
  choose to save — your pin, your car's position, where to search — exactly as
  if you had tapped that place on the map.
- **While your phone is being followed, its position does not leave it.** The
  app works out on the device how many minutes away you are, and sends that
  one number — when it changes, at most every few seconds; otherwise about
  once a minute. The server therefore learns roughly how far you are from
  where you are headed and how quickly that is shrinking — not where you are
  or which way you are coming from.
- **An arrival estimate works the same way**: the reading becomes "about 30
  minutes" on the device, and the minutes are what get sent.

About the setting itself:

- It is kept on the device and never sent to the server.
- It belongs to the account that chose it. Someone else who signs in on the
  same device starts at "only when I tap", and deleting an account removes it.
- The browser has its own location permission on top of this, and the
  browser's answer wins: if it says no, the app can read nothing, whatever
  the setting.
- **Sharing location is never required.** Every place can be set by tapping
  the map.

And two limits that come from being a web app: browsers share location only
with pages loaded over HTTPS, and only while the page is open. "Always" cannot
follow a phone whose browser has been closed; when that happens the last
estimate simply counts down on the server's clock.

## The map's imagery

The map is drawn in the browser by a library that ships with the app
(`public/vendor/maplibre-gl/`), so no third party is contacted to load code.
The **map itself** is different: the browser fetches it directly from
whoever serves it. By default that is OpenFreeMap, which serves
OpenStreetMap's map data; if it can't be reached, a page on a web address
falls back to OpenStreetMap's own tile server.

- **That provider sees** which areas of the map are looked at and at what
  zoom, the device's IP address, its browser's usual request details, and
  normally the address of the site the map is on.
- **That provider is not sent** anything about accounts, pins, spots or
  requests. Those are drawn on top of the pictures, inside the browser.
- The area someone looks at most is, in practice, the area around their pin.
  A privacy notice should say so, and name the provider.

The app does not store map pictures itself (the browser's ordinary cache
may), and where the map was last looking is forgotten at sign-out.

## What passwordless sign-in buys

Sign-in is a 6-digit code sent by email — or by text message to a mobile
number, where the operator has set that up. The first code for a new address
or number creates the account. So:

- **There is no password database.** The most damaging thing in a typical
  breach — reusable credentials — does not exist here.
- Codes and session tokens are stored only as keyed hashes, so a leaked copy
  of the stored data does not yield a working login.
- Codes are single-use, expire in 10 minutes, allow 5 guesses each, and are
  limited to 5 per email per hour — at most 25 guesses an hour against a
  million possibilities.
- Requesting a code answers the same way whether or not the address has an
  account, so the sign-in form can't be used to find out who has signed up.
- Codes are never written to disk, even where the rest of the data is.
- On top of the limits per address or number, each network address is limited
  in how many codes it can ask for and how many it can try. That is what stops
  someone working through a list of other people's emails or numbers.

The trade-off is a dependency on delivery, which is why it is pluggable (see
`server/mailer.js` and `server/sms.js`) rather than built in. Whichever
service delivers the code is given the email address or number and the code,
and nothing else.

**A mobile number is a little more revealing than an email address** — it is
harder to make a throwaway one — and each text costs money, which makes the
sign-in form a target for running up a bill. So signing in by number is off
until the operator turns it on, and there is an overall cap on texts per hour.

**One exception, for app stores.** Google requires a way for its reviewers to
sign in, and they cannot receive a code. So the operator can name one address
that signs in with a fixed code instead (`REVIEW_LOGIN`, `REVIEW_CODE`). It is
off unless both are set, it works for that one account only, and wrong guesses
at it are cut off after ten in an hour.

## Why not a driver's license number

Using a driver's license number to sign in, or collecting it at sign-up, was
considered and left out. The reasoning:

- **It does not prove who someone is.** A license number is printed on a card
  that gets photographed, photocopied and typed into forms. Knowing a number
  is not evidence of being its owner, and the app has no way to check one
  against the issuing state.
- **It is among the most regulated things an app can hold.** In California —
  and it is typical — a name together with a driver's license number is
  "personal information" whose loss must be reported to everyone affected,
  and a license number is "sensitive personal information" under the state's
  privacy law. Holding it turns any security lapse into a legal event.
- **Google Play looks harder at it.** Government ID numbers must be declared,
  justified by what the app does, and never shown to other users.
- **It adds nothing to matching.** The match depends on the car's length and
  where it is. The account already avoids license plates for the same reason.

What a license number would be *for* — knowing that an account is a real,
single, licensed driver — is better met in two other ways:

- **A verified mobile number**, which the app now supports. It is the usual
  way to make accounts costly to fake.
- **An identity check by a service built for it**, if more is ever needed —
  most likely for renting out private spots, where money and people's homes
  are involved. Such a service looks at the license and answers "verified" or
  "not". The app would store that answer and never the number.

## Reports, blocking and suspension

People in a swap are strangers meeting on a street, and their names and notes
are seen by other people, so the app has to offer a way to report and to
block. What that involves:

- **A report** is seen only by the operator. It records who made it, who it
  is about, what was wrong, and a copy of what was on screen — because the
  spot itself will have been deleted long before anyone reads the report. The
  person reported is not told who reported them, or that they were.
- **A block** is recorded on the blocker's account. Neither person is then
  shown the other's spots or matched with them. The person blocked is not
  told, and nothing they can see changes in a way that would give it away.
- **The person you last swapped with** is remembered for 24 hours, so that
  you can still report or block them once the swap has gone from the screen.
  After that the app no longer knows who it was.
- **A suspension** is the operator's decision. The account can still sign in,
  see that it is suspended, and delete itself. A keyed hash of its email or
  number is kept so that deleting the account and starting again does not
  shake the suspension off.
- **Only someone you can see can be reported or blocked** — the other person
  on a spot shown to you, or the person you last swapped with. An account's
  id on its own names nobody, so ids cannot be fished for.

## Why vehicle details, and how precise

A parallel spot is about as long as the car that just left it. So the one
measurement that decides whether a handoff works is **vehicle length**, and
that is all the sizing uses:

- Make and model are looked up in a built-in table (`server/vehicles.js`). If
  the vehicle isn't listed, the user picks a size class instead.
- Length is per model — not per year or trim, which differ by a few
  centimeters and are absorbed by the "tight fit" margin.
- **Not collected:** license plate, VIN, registration, model year. None of
  them improves the match, and plates and VINs identify a person.

Color is optional and exists only so the arriving driver can spot the car.

## Kudos

Kudos is a count of completed swaps, shown next to a display name so that
neighbors can tell someone reliable from someone new. It records *that* swaps
happened, not where, when or with whom. A swap that ends because someone else
took the spot, because either person cancelled, or because nobody confirmed
it, adds nothing.

Either person in a swap can confirm it, which is convenient and also means
Kudos can be inflated by two cooperating accounts. That is acceptable while
Kudos is only a number on a card. It is not a sound basis for anything with
consequences — priority, perks, removing people — until a swap needs both
people to confirm.

## What is never collected

- **Passwords** — there are none.
- **Driver's license numbers, or any other government ID.** See above.
- **A trail of where you have been.** Positions arrive only as places you
  chose to save, and the only one kept beyond a swap is your pin.
- **Your position while you are being followed.** Only "minutes away" is sent.
- **License plates, VINs, registration.**
- **Real names, phone numbers, payment details.** The display name is whatever
  the user types, and Pro has no billing behind it in this prototype.

## Deleting an account

"Delete account" in the app calls `DELETE /api/me`, which immediately removes
the account — email, vehicle, pin and Kudos — along with every session, any
pending code, and anything that user has in progress. If they were in the
middle of a swap, the other person is told — though no longer with whom — and,
if they were the one waiting for the spot, goes to the front of the line. The
deleted user also disappears from other people's block lists, and any reports
made about them are deleted. On the device, the location setting and the map's
last view are cleared too.

Three things outlast the account, none of which names it:

- **Reports the user made** about other people stay, so they can still be
  acted on, with the user's account removed from them.
- **If the account was suspended**, the hash that keeps it suspended stays.
- **Anonymous lifecycle events**, which never referred to the account.

Apart from a suspension, the same email or number can later start a fresh
account. The same steps are set out for users at `/delete-account`, which also
works for someone who no longer has the app.

## The prototype vs. a real deployment

Run with no settings, the server keeps everything in memory, so **accounts are
lost when it restarts**. That is fine for trying it out and wrong for real
users. `docs/HOSTING.md` walks through a real deployment; in terms of data, it
needs:

1. **Somewhere to keep the accounts.** Setting `DATA_FILE` keeps all data in
   one file, readable only by the server's own user, rewritten whole and never
   left half-written. That is enough for a few neighborhoods. Put it on a disk
   your host encrypts, and back it up — it holds the emails, numbers and pins.
   A database is the step after, and is needed before any money is involved.
   Consider, too, whether the pin needs meter precision at all: rounded to a
   few tens of meters it would match just as well.
2. **A real mailer**, plugged in through `MAILER_MODULE`; an adapter for one
   provider is included. In production the server refuses sign-ins without
   one rather than logging codes.
3. **HTTPS**, so tokens and codes are not readable in transit. Browsers also
   refuse to share location with a page that is not served over it. Behind a
   proxy that provides it, the server redirects plain http and tells browsers
   to insist on https from then on.
4. **A map provider chosen on purpose.** The defaults are OpenFreeMap, a
   free public service paid for by donations, and OpenStreetMap's own tile
   server, which is for light use and comes with a usage policy. Real traffic
   needs a provider with terms that fit, or a map you host — and whichever it
   is becomes a party that sees what your users look at.
5. **The proxy setting right.** Limits per network address are built in, but
   they depend on the server knowing each visitor's real address. Behind a
   host's proxy that means `TRUST_PROXY=1` (the default on the hosts the server
   recognizes); set wrongly, every visitor looks like the same one.
6. **The privacy policy and terms reviewed.** The pages at `/privacy`,
   `/terms` and `/delete-account` are drafts that match what the software
   does, and the terms are accepted before a profile can be created. An email
   or number plus a neighborhood, vehicle and the place someone parks is
   personal data under GDPR and CCPA, and location is treated as especially
   sensitive; have the wording checked for where you operate, and make sure it
   names your actual hosting, email, text and map providers.
7. **Someone reading the reports.** Reporting only protects anyone if reports
   are acted on. That needs `ADMIN_TOKEN` set and a person who checks.

One limit that accounts do not fix: neighborhood codes are still free text and
a pin can be dropped anywhere, so anyone can join any neighborhood and see the
announcements near any place. Verifying that someone actually parks there is
on the roadmap.

## The standalone demo

`spotswap-standalone.html` has no server at all. Its accounts, pins and swaps
live in that browser's own storage and go nowhere; the "neighbors" in it are
generated, not real people; and sign-in codes are shown on screen because a
file cannot send email. Nothing is hashed there, because there is nobody to
protect the data from — it never leaves the browser it was typed into.

Reports made in the demo are stored with everything else in that browser;
there is no operator to read them.

The one thing it does fetch is the map, from OpenFreeMap, on the terms
described above. Opened from a file, it never asks OpenStreetMap's own tile
server, which refuses pages that have no web address. If you would rather not
use your own location in it, the *Demo: use a sample location* button stands
you outside the Empire State Building instead, and *Reset demo data* erases
everything the file has stored.
