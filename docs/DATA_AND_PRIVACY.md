# What SpotSwap stores, and where

**User information is stored on the server.** Accounts are what make the
matching trustworthy: one stable vehicle per person, so a spot is only offered
to cars that fit it; a saved place to park, so it is only offered to people
who will walk that far; and Kudos, so there is some record of who follows
through. The cost is that the service holds an email address per user, which
is personal data and has to be treated that way.

The design keeps that cost as small as it can be: **the account is the only
thing that persists, there are no passwords to steal, nothing records where
anyone has parked, and everything about a swap deletes itself when it ends.**

## What is stored

| Data | Where | How long | Who can see it |
|---|---|---|---|
| Email address | Server (account) | Until the account is deleted | Only its owner |
| Display name | Server (account) | Until changed or deleted | Neighbors, on that user's announcements; and their swap buddy |
| Kudos (count of completed swaps) | Server (account) | Until the account is deleted | Neighbors, next to the display name |
| Vehicle: make, model, color, length, size class | Server (account) | Until changed or deleted | Neighbors, on that user's announcements |
| Neighborhood code | Server (account) | Until changed or deleted | Nobody; it decides which list you are on |
| Parking pin, walking radius, "I don't mind walking" | Server (account) | Until changed or deleted | **Only its owner** |
| Pro switch | Server (account) | Until changed | Only its owner |
| Sign-in code | Server, as a keyed hash only | 10 minutes, single use | Nobody (delivered by email) |
| Session token | Server as a keyed hash; the token itself on the user's device | 30 days, or until sign-out | Nobody |
| Announcement: leaving time, where the car is, optional note, vehicle label and size | Server | Until completed, cancelled, lost or expired — minutes | Neighbors in the same neighborhood |
| Request for a spot: where to search, how far, arrival time | Server | Until matched and finished, cancelled, or 45 minutes past the arrival time | Only its owner — except that, once matched, the leaver is shown when to expect them |
| Who is taking a spot | Server | Same lifetime as the swap | Only the two people in that swap; others just see the spot is taken |
| The latest notice ("your spot was taken…") | Server | Until dismissed, or replaced by a newer one | Only its recipient |
| "Hide spots too small" preference | Device only | Until cleared | Nobody |

Anonymous lifecycle events — an announcement created, claimed, completed,
lost or expired, with neighborhood, size class, fit, distance in blocks and
timings — are logged for tuning the matching rules. They carry no account id,
email, name or location.

## Locations: a sketch, not a map

This matters most, so it is worth being exact about.

**The app does not use GPS and does not hold real-world coordinates.** Every
neighborhood is drawn as the same schematic grid of blocks. A "location" is a
point the user tapped on that sketch — "6th St between Hazel & Maple Ave" on a
made-up street grid. That is true of the parking pin, of where a car is
parked, and of where a request searches.

So, today:

- A neighbor sees the block a departing car is on. That is the point of the
  app, and it is the same thing they would see by walking past.
- **Nobody but you sees your parking pin**, or where your requests search.
  The pin is the closest thing here to a home address, and it is used only to
  measure distance for you.
- An announcement's location is deleted with the announcement. Nothing keeps a
  history of where a user has parked or looked.

**Moving to real maps changes this, and should be a deliberate step.** A real
street map means real coordinates for pins and parked cars, and reading
arrival times from a phone — which the Pro pre-arrival feature would want —
means following a device's location while a request is open. Before that is
built: ask for location only when it is needed, never keep a trail of it, snap
stored positions to the block rather than the exact spot, and keep the rule
that a pin is visible only to its owner.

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
- **GPS coordinates or any real-world position.** See above.
- **Location history.**
- **Real names, phone numbers, payment details.** The display name is whatever
  the user types, and Pro has no billing behind it in this prototype.

## Deleting an account

"Delete account" in the app calls `DELETE /api/me`, which immediately removes
the account — email, vehicle, pin and Kudos — along with every session, any
pending code, and anything that user has in progress. If they were in the
middle of a swap, the other person is told and, if they were the one waiting
for the spot, goes to the front of the line. Nothing about the deleted user
remains on the server, and the same email can later start a fresh account.

## The prototype vs. a real deployment

The prototype keeps everything in memory, so **accounts are lost when the
server restarts**. That is fine for trying it out and wrong for real users.
Before that, it needs:

1. **A database for accounts** — and only accounts. Announcements and requests
   can stay in memory or a store that expires entries; losing them on restart
   costs a few minutes of data. Encrypt it at rest; the email and pin columns
   are the sensitive ones.
2. **A real mailer**, plugged in through `MAILER_MODULE`. In production the
   server refuses sign-ins without one rather than logging codes.
3. **HTTPS**, so tokens and codes are not readable in transit.
4. **Rate limiting by IP address** on the sign-in endpoints. The per-email
   limits above stop guessing, but someone who knows a user's address could
   still use up that address's hourly code allowance to keep them from signing
   in; only limits by source can stop that.
5. **A privacy notice and consent at sign-up.** An email address plus a
   neighborhood, vehicle and preferred place to park is personal data under
   GDPR and CCPA. Access and deletion are already covered by `GET /api/me` and
   `DELETE /api/me`.
6. **A decision about real maps and location**, as described above, before any
   real-world coordinate is collected.

One limit that accounts do not fix: neighborhood codes are still free text, so
anyone can join any neighborhood by typing its code. Verifying that someone
actually parks there is on the roadmap.

## The standalone demo

`spotswap-standalone.html` has no server at all. Its accounts, pins and swaps
live in that browser's own storage and go nowhere; the "neighbors" in it are
generated, not real people; and sign-in codes are shown on screen because a
file cannot send email. Nothing is hashed there, because there is nobody to
protect the data from — it never leaves the browser it was typed into.
