# Paid features and private spots: what could be built

An exploration, at the owner's request. **Nothing in this document is built.**
It sets out what could be charged for, what must not be, and what it would
take to let people rent out their own driveways and garages.

## The line that decides everything

**Public street parking cannot be sold, and neither can a place in line for
it.** In 2014 San Francisco's city attorney ordered three apps — MonkeyParking,
Sweetch and ParkModo — to stop letting drivers sell the public spots they were
leaving. The city's police code prohibits buying, selling or leasing public
on-street parking; drivers faced fines of up to $300 each time, and the apps
shut down there. MonkeyParking argued it was only selling information about a
spot; the city did not accept that.

SpotSwap is on the right side of that line today: nothing is paid for a
public spot, the queue is first come first served, and the terms forbid money
changing hands. Every idea below is measured against keeping it there.

Two kinds of thing *can* be charged for:

1. **The app's own conveniences** — a subscription, as "Pro" is now.
2. **Parking on private property** — a driveway or garage belongs to someone,
   and they may rent it out.

They are very different sizes of project. The first is a billing integration.
The second is a second product.

---

## Part 1: a paid tier

### What it could include

| Feature | What it is | Notes |
|---|---|---|
| **Ask before you arrive** (exists) | Request a spot from the road; hold the request until you are 10–20 minutes away | The closest to the line of anything here. It stays defensible only while it buys *timing*, never *priority*: a Pro request joins the same queue as everyone else's. |
| **Routines** | "I leave at 8:10 on weekdays" announces by itself; "I'm home about 6:15" asks by itself | The strongest candidate: it removes the daily chore, and regular announcers are what make the free app work for everyone else. |
| **Alerts** | A notification when a spot that fits opens near one of your places | Needs push notifications, which the Android app can deliver. |
| **More saved places** | Home, work, the gym; switch with a tap | Simple, low risk. |
| **More than one vehicle** | Pick which car you are in today | Simple. Size matching already works per vehicle. |
| **Street-cleaning and time-limit reminders** | "Move your car by 8 am Thursday" for where you parked | High value in cities with alternate-side rules. The work is getting each city's rules; some cities publish them. |
| **Where did I park?** | Remembers where you left the car, on the device only | Fits the app's no-history stance if it never leaves the phone. |

### What it must not include

- **Priority in the queue.** Paying to be matched ahead of a neighbor is
  paying for a public spot in all but name.
- **Paying the person who is leaving**, including tips. A payment tied to a
  public spot is the thing that was banned.
- **A guarantee.** A spot can always be taken by someone who has never heard
  of the app.

### Price and how to collect it

- **Shape:** a small subscription — a few dollars a month, less by the year —
  with a free trial. The free app has to remain fully useful: paying
  customers only get matched if the free users are there to match with.
- **On Google Play,** features of the app itself are "digital goods", and
  Play's billing rules apply to them. Those rules are in flux: in the United
  States Play's own billing has not been mandatory since October 2025, and a
  new fee structure began rolling out in mid-2026. Check the current policy
  when the time comes.
- **On the web,** a payment processor such as Stripe handles subscriptions
  directly.
- **In the app,** "Pro" is already a flag on the account; it would be set by
  the payment provider's confirmation instead of by a switch.

**What it needs first:** a real database (payments must never be lost),
somewhere to receive the payment provider's confirmations, and a way to
restore a purchase on a new phone.

**Suggested first version:** routines, alerts and extra saved places,
alongside the existing ask-before-you-arrive.

---

## Part 2: renting out private spots

*People with an unused driveway or garage list it; drivers find one near
where they are going, book it for a time, and pay.*

This is an established business. SpotHero, JustPark and Neighbor all do it,
in different forms. That is reassuring — it is legal and people pay for it —
and a warning: the hard parts are not the software.

### How it would work

**A host lists a space:** where it is; the longest vehicle that fits; whether
it is covered, gated, or has a charger or a height limit; when it is free; a
price by the hour, day or month; and whether a booking needs their approval.

**A driver searches** by place, time and vehicle. The length check SpotSwap
already does for street spots applies directly: a listing is only offered to
cars that fit.

**They book and pay.** As with street spots now, the exact address and the
access instructions are shown only once a booking is confirmed; before that,
the map shows the block.

**Afterwards** each rates the other, and the host is paid.

### What carries over from what exists

Accounts, vehicle sizes and the fit rule, the map and walking radius,
approximate-then-exact locations, reporting, blocking, suspension, and the
terms and privacy pages.

### What is new, and it is most of the work

| Area | What it involves |
|---|---|
| **Payments** | Taking the driver's money, holding it, paying the host less a commission, refunds, and disputed charges. A marketplace payment service (Stripe Connect is the usual one) does this and also verifies each host's identity and bank account, which the law requires of whoever pays people out. |
| **Bookings** | A calendar per listing, no double-booking, time zones, extensions, and what happens when someone overstays or the space is blocked on arrival. |
| **A real database** | Bookings and money cannot live in a file that is rewritten whole. This is the point at which the data moves to a database. |
| **Addresses** | Hosts type an address; the app needs address search, which it does not have. A host's home address is also far more sensitive than anything the app holds today. |
| **Photos** | Listings need them; they need storing and moderating. |
| **Support** | Someone has to answer when a driver arrives and cannot get in. |

### Trust, and where an ID check belongs

Money and private property raise the stakes on knowing who people are:

- **Hosts** are identified by the payment service as a condition of being
  paid. They should also confirm they have the right to rent the space: that
  they own it, or that their lease and any homeowners' association allow it.
- **Drivers** are identified by a verified phone number and a payment card.
  If more is wanted, this is the place for a **driver's license check** — done
  by an identity-verification service that looks at the license and answers
  "verified" or "not". The app stores that answer, never the license number.

### Rules and money owed to others

- **Local rules.** Some cities restrict renting out residential parking, and
  leases and homeowners' associations often forbid it.
- **Parking taxes.** Several large cities tax paid parking, and may expect
  the platform to collect it.
- **Income reporting.** Payouts to hosts are reportable income; the payment
  service produces the tax forms.
- **Liability.** A car damaged on someone's driveway, or a driveway damaged
  by a car, is a dispute the platform will be drawn into. Neighbor advertises
  $1 million of liability protection for its hosts; that is insurance the
  platform arranges and pays for.

The practical consequence is that this launches **one city at a time**, with
that city's rules checked first.

### On Google Play

Renting a physical parking space is a physical service. Play's payment policy
puts physical services outside its own billing system, so payment would go
through an ordinary processor. Parking is not named in Google's examples, so
confirm that reading with Google before relying on it.

### What it costs to run, in rough terms

Comparable services take a commission from the host, a fee from the driver,
or both. Neighbor publishes a host fee of 4.9% plus $0.30 per payout, with a
separate fee charged to renters; others take considerably more. Out of that
come card-processing fees, insurance, support, and refunds.

### How it could be approached in stages

0. **Find out whether anyone wants it.** A "list my driveway" form and a
   waiting list, in one neighborhood, with no payments. The scarce thing in
   every marketplace is supply; this measures it for almost nothing.
1. **Monthly rentals only.** Few transactions, nothing time-critical, every
   booking approved by the host. The simplest thing that takes money.
2. **Hourly and daily bookings**, with instant booking and a calendar.
3. **Events and pricing** — match days, street-cleaning days.

### The risks, plainly

- **Supply.** Without listings there is nothing to sell, and drivers do not
  come back to an empty map.
- **Confusing the two products.** The free street-spot swap must stay
  visibly, unmistakably free, or the whole app inherits the legal problem
  described at the top.
- **Fraud and disputed charges**, which arrive with any payment flow.
- **Safety.** This sends strangers to people's homes.
- **Regulation** that differs by city and changes.
- **Support load**, which grows with every booking, unlike the swap app.

## Questions that are yours to answer

1. Is the paid tier meant to cover costs, or to be the business?
2. For private spots: which city first, and monthly or hourly?
3. Who answers the phone when a booking goes wrong?
4. Is an ID check wanted for the free swap as well, or only where money and
   private property are involved?

## Sources

- San Francisco and the parking apps, 2014:
  [CBS News](https://www.cbsnews.com/sanfrancisco/news/san-francisco-clamps-down-on-monkey-parking-app-that-allows-drivers-to-auction-public-parking-spots/),
  [NPR](https://www.npr.org/sections/alltechconsidered/2014/07/02/326173994/apps-that-share-or-scalp-public-parking-spots),
  [KQED](https://www.kqed.org/news/141550/parking-apps-switch-off-in-san-francisco-before-city-deadline)
- Google Play payments policy:
  [what must and must not use Play's billing](https://support.google.com/googleplay/android-developer/answer/9858738),
  [changes in the United States](https://support.google.com/googleplay/android-developer/answer/15582165)
- Neighbor's published host terms: [neighbor.com](https://www.neighbor.com/storage/smb)
- JustPark for hosts: [justpark.com](https://www.justpark.com/how-it-works/rent-out-your-driveway)
