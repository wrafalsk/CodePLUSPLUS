# What SpotSwap stores, and where

**Yes — with accounts, user information is stored on the server.** The first
prototype avoided that with throwaway pseudonyms. Accounts are a deliberate
step up from it: they are what make vehicle size-matching trustworthy (one
stable vehicle per person), let someone sign in from a second device, and make
it possible to remove an abusive user. The cost is that the service now holds
an email address per user, which is personal data and has to be treated that
way.

The design keeps that cost as small as it can be: **the account is the only
thing that persists, there are no passwords to steal, and everything about
where and when people park deletes itself.**

## What is stored

| Data | Where | How long | Who can see it |
|---|---|---|---|
| Email address | Server (account) | Until the account is deleted | Only its owner |
| Display name, neighborhood code | Server (account) | Until changed or deleted | Neighbors, on that user's announcements |
| Vehicle: make, model, color, length, size class | Server (account) | Until changed or deleted | Neighbors, on that user's announcements |
| Sign-in code | Server, as a keyed hash only | 10 minutes, single use | Nobody (delivered by email) |
| Session token | Server as a keyed hash; the token itself on the user's device | 30 days, or until sign-out | Nobody |
| Departure announcement: leaving time, block-level location text, vehicle label and size | Server | Until completed, cancelled or expired — minutes | Neighbors in the same neighborhood |
| Claim ("I'm heading there") | Server | Same lifetime as the announcement | Neighbors in the same neighborhood |
| "Hide spots too small" preference | Device only | Until cleared | Nobody |

Anonymous lifecycle events (created / claimed / completed / expired, with
neighborhood, size class, fit and timings) are logged for tuning the grace
period and the sizing margin. They carry no account id, email or location text.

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

## What is never collected

- **Passwords** — there are none.
- **GPS coordinates.** Locations are block-level text the user types
  ("Elm St between 3rd & 4th"). That is enough to find a car and does not
  build a map of where anyone lives.
- **Location history.** An announcement is deleted the moment it is completed,
  cancelled or expired. Nothing records where a user has parked.
- **Real names, phone numbers, payment details.** The display name is whatever
  the user types.

## Deleting an account

"Delete account" in the app calls `DELETE /api/me`, which immediately removes
the account, every session, any pending code, and any announcement or claim
that user has in play. Nothing about them remains on the server afterwards,
and the same email can later start a fresh account.

## The prototype vs. a real deployment

The prototype keeps everything in memory, so **accounts are lost when the
server restarts**. That is fine for trying it out and wrong for real users.
Before that, it needs:

1. **A database for accounts** — and only accounts. Announcements can stay in
   memory or a TTL store; losing them on restart costs a few minutes of data.
   Encrypt it at rest; the email column is the sensitive one.
2. **A real mailer**, plugged in through `MAILER_MODULE`. In production the
   server refuses sign-ins without one rather than logging codes.
3. **HTTPS**, so tokens and codes are not readable in transit.
4. **Rate limiting by IP address** on the sign-in endpoints. The per-email
   limits above stop guessing, but someone who knows a user's address could
   still use up that address's hourly code allowance to keep them from signing
   in; only limits by source can stop that.
5. **A privacy notice and consent at sign-up.** An email address plus a
   neighborhood and vehicle is personal data under GDPR and CCPA. Access and
   deletion are already covered by `GET /api/me` and `DELETE /api/me`.

One limit that accounts do not fix: neighborhood codes are still free text, so
anyone can join any neighborhood by typing its code. Verifying that someone
actually parks there (for example with opt-in coarse location at sign-up) is
on the roadmap.
