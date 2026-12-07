# What SpotSwap stores, and where

**User information is stored on the server.** Accounts are what make the
matching trustworthy: one stable vehicle per person, so a spot is only offered
to cars that fit it; a saved place to park, so it is only offered to people
who will walk that far; and Kudos, so there is some record of who follows
through. The cost is that the service holds an email address and a parking pin
per user, which are personal data and have to be treated that way.

The design keeps that cost as small as it can be: **the account is the only
thing that persists, there are no passwords to steal, the app reads your
location only when you ask it to unless you have said otherwise, nothing keeps
a history of where anyone has been, and everything about a swap deletes itself
when it ends.**

## What is stored

| Data | Where | How long | Who can see it |
|---|---|---|---|
| Email address | Server (account) | Until the account is deleted | Only its owner |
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

Sign-in is an emailed 6-digit code; the first code for a new address creates
the account. So:

- **There is no password database.** The most damaging thing in a typical
  breach — reusable credentials — does not exist here.
- Codes and session tokens are stored only as keyed hashes, so a leaked copy
  of the stored data does not yield a working login.
- Codes are single-use, expire in 10 minutes, allow 5 guesses each, and are
  limited to 5 per email per hour — at most 25 guesses an hour against a
  million possibilities.
- Requesting a code answers the same way whether or not the address has an
  account, so the sign-in form can't be used to find out who has signed up.

The trade-off is a dependency on email delivery, which is why it is pluggable
(see `server/mailer.js`) rather than built in.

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
middle of a swap, the other person is told and, if they were the one waiting
for the spot, goes to the front of the line. Nothing about the deleted user
remains on the server, and the same email can later start a fresh account. On
the device, the location setting and the map's last view are cleared too.

## The prototype vs. a real deployment

The prototype keeps everything in memory, so **accounts are lost when the
server restarts**. That is fine for trying it out and wrong for real users.
Before that, it needs:

1. **A database for accounts** — and only accounts. Announcements and requests
   can stay in memory or a store that expires entries; losing them on restart
   costs a few minutes of data. Encrypt it at rest; the email and pin columns
   are the sensitive ones. Consider whether the pin needs meter precision at
   all: rounded to a few tens of meters it would match just as well.
2. **A real mailer**, plugged in through `MAILER_MODULE`. In production the
   server refuses sign-ins without one rather than logging codes.
3. **HTTPS**, so tokens and codes are not readable in transit. Browsers also
   refuse to share location with a page that is not served over it.
4. **A map provider chosen on purpose.** The defaults are OpenFreeMap, a
   free public service paid for by donations, and OpenStreetMap's own tile
   server, which is for light use and comes with a usage policy. Real traffic
   needs a provider with terms that fit, or a map you host — and whichever it
   is becomes a party that sees what your users look at.
5. **Rate limiting by IP address** on the sign-in endpoints. The per-email
   limits above stop guessing, but someone who knows a user's address could
   still use up that address's hourly code allowance to keep them from signing
   in; only limits by source can stop that.
6. **A privacy notice and consent at sign-up.** An email address plus a
   neighborhood, vehicle and the place someone parks is personal data under
   GDPR and CCPA, and location is treated as especially sensitive. The notice
   has to cover the location settings and the map provider. Access and
   deletion are already covered by `GET /api/me` and `DELETE /api/me`.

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

The one thing it does fetch is the map, from OpenFreeMap, on the terms
described above. Opened from a file, it never asks OpenStreetMap's own tile
server, which refuses pages that have no web address. If you would rather not
use your own location in it, the *Demo: use a sample location* button stands
you outside the Empire State Building instead, and *Reset demo data* erases
everything the file has stored.
