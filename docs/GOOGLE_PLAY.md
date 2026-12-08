# Getting SpotSwap onto Google Play

SpotSwap is a web app. On Google Play it ships as a **Trusted Web Activity**:
a small Android app whose only job is to open the hosted site full-screen,
with no browser bar. Google supports this route and provides the tool for it.

So the order is: **host the app** at its permanent HTTPS address (see
[HOSTING.md](HOSTING.md)), then package and submit it. Nothing here can be
finished before the app has a real address.

Google's rules change. What follows was checked against Google's own pages in
December 2026; the links at the end are where to check again.

## What the app already does for Google's rules

| Google requires | How SpotSwap meets it |
|---|---|
| **A privacy policy** at a public address | `/privacy` |
| **Account deletion** from inside the app, *and* from a web page that works without the app | *Delete account* on the home screen; `/delete-account` explains every route and exactly what is removed |
| **Apps where people see each other's content** must have people accept terms first, let them **report** and **block** users and content, and have someone act on reports | Terms are accepted before a profile can be created (`/terms`); every card and swap notice has separate *Report* and *Block* links; you read and act on reports through the admin routes (see HOSTING.md) |
| **A way in for reviewers**, where sign-in uses a one-time code they cannot receive | `REVIEW_LOGIN` and `REVIEW_CODE` create one account that signs in with a fixed code |
| **Location** used only with a clear in-app explanation, and background location only with special approval | Location is read when a location button is tapped, with the explanation beside the button and under *Location access*. It is never read in the background |
| **Sensitive data handled carefully** | HTTPS only, with browsers told to insist on it; pages may run only this site's own code; no passwords; codes and sessions stored only as hashes |
| **An installable web app** | Manifest, PNG icons at 192 and 512 pixels and a croppable one, a service worker, HTTPS |
| **Proof the site and the Android app belong together** | `/.well-known/assetlinks.json`, filled in from two settings (step 5) |
| **No undeclared advertising or tracking** | There is none: no ads, no analytics, no third-party code |

## What you need to do

**1. Open a Play Console developer account**, with a one-time registration fee
and identity verification. Choose the kind with care:

- A **personal** account created after 13 November 2023 has to run a
  **closed test with at least 12 testers, opted in for 14 days in a row**,
  before it may apply to publish. If someone drops out, the count can fall
  below 12 and the clock starts again. Line up more than 12 people.
- An **organization** account skips that, but needs a registered business and
  a D-U-N-S number, which can take weeks to obtain.

**2. Host the app** at an address on a domain you control. The address is
permanent: it is built into the Android app.

**3. Finish the public pages.** Set `OPERATOR_NAME` and `SUPPORT_EMAIL`, then
read `/terms`, `/privacy` and `/delete-account` as a user would. They are
drafts that match what the software does. Have the legal wording — liability,
which law applies, your backups — reviewed for where you operate.

**4. Package it** with Google's tool, Bubblewrap. On a computer with Node:

```bash
npx @bubblewrap/cli init --manifest https://YOUR-DOMAIN/manifest.webmanifest
npx @bubblewrap/cli build
```

`init` asks a series of questions. The ones that matter:

- **Application ID** — something like `com.yourname.spotswap`. It can never
  be changed once published.
- **Signing key** — it creates one. Back up the key file and its passwords
  somewhere safe; without them you cannot publish updates.
- **Location** — say yes to location delegation, so that the location prompt
  is Android's own.

`build` produces `app-release-bundle.aab`, the file Play wants. New apps must
target **Android 16 (API level 36)** or later; if the Play Console rejects the
upload for its target level, update Bubblewrap and build again.

**5. Tie the app to the site.** Create the app in the Play Console and upload
the bundle to a testing track. Under the app's signing settings, Play shows
the SHA-256 fingerprint of the **app signing key**. Set, on the server:

```
ANDROID_PACKAGE_NAME=com.yourname.spotswap
ANDROID_SHA256_FINGERPRINTS=<Play's app signing fingerprint>,<your upload key's fingerprint>
```

and redeploy. `https://YOUR-DOMAIN/.well-known/assetlinks.json` should then
show both. Until it does, the app opens the site with a browser bar across the
top — that bar is the sign that this step is not finished.

**6. Fill in the "App content" forms.** Suggested answers:

| Form | Answer |
|---|---|
| Privacy policy | `https://YOUR-DOMAIN/privacy` |
| App access | "All or some functionality is restricted." Give the `REVIEW_LOGIN` address and `REVIEW_CODE`, with instructions: enter the address, tap *Send me a code*, enter the code. Complete that account's profile yourself first |
| Ads | No |
| Content rating | Fill in the questionnaire: users interact and can see each other's names and short notes; locations are shared between users; no purchases yet |
| Target audience | 18 and over |
| Data safety | See the next section |
| Data deletion | Yes, with `https://YOUR-DOMAIN/delete-account` |

**7. Write the store listing**: name, short and full description, the icon
(`public/icons/icon-512.png`), a 1024 × 500 feature graphic, and at least two
phone screenshots. Describe what the app does without promising a spot — a
listing that guarantees parking is a claim the app cannot keep.

**8. Test, then apply.** Run the closed test if your account needs it, then
apply for production access.

## The Data safety form

The form asks what is *collected* (leaves the device and is kept) and what is
*shared* (passed to someone else). Check these against the form as it appears.

| Data type | Collected | Why | Notes |
|---|---|---|---|
| Email address | Yes | App functionality, account management | Sign-in |
| Phone number | Only if `SMS_MODULE` is on | App functionality, account management | Sign-in |
| Name | Yes | App functionality | The display name; need not be a real name |
| User IDs | Yes | App functionality | The account's internal id |
| Precise location | Yes | App functionality | The places people save: their pin, where their car is, where a search is centered. Optional — a place can be set by tapping the map |
| Other user-generated content | Yes | App functionality, safety | Notes on spots; the text of reports |
| Vehicle make, model and color | Yes — under "Other info" | App functionality | |
| Financial info, contacts, photos, messages, health, browsing history, device identifiers | No | | |

- **Is data encrypted in transit?** Yes.
- **Can users ask for their data to be deleted?** Yes.
- **Is any data shared?** This needs a decision. The map is fetched by the
  phone directly from the map service, which therefore learns roughly which
  area is being looked at. Either declare approximate location as shared for
  app functionality, or use a map provider you have a contract with as your
  service provider, in which case it is not counted as sharing.

## What could get it refused or removed

- **Reports that nobody reads.** The report and block features are required,
  and so is acting on them. Keep `ADMIN_TOKEN` set and check the reports.
- **Money changing hands for public spots.** Selling, renting or auctioning
  public street parking is illegal in some cities — San Francisco shut down
  three apps for it in 2014 — and Play does not allow apps that facilitate
  illegal activity. The terms forbid it and the app has no way to pay another
  user. Keep it that way; see `PAID_TIER_AND_PRIVATE_SPOTS.md`.
- **Paid features sold the wrong way.** Features of the app itself (Pro) sold
  inside the Android app fall under Play's billing rules, which have been
  changing — in the United States, Play's own billing has not been mandatory
  since October 2025. Physical services, which renting a private parking space
  would be, are outside Play's billing altogether. Check the current policy
  before charging for anything.
- **Background location.** Reading location while the app is closed needs a
  separate declaration and approval. The app does not do it; a future native
  version that did would need that approval first.
- **Government ID numbers.** The app does not collect any. If that ever
  changes, Play requires it to be declared, justified, and never shown to
  other users. `DATA_AND_PRIVACY.md` explains why the app verifies people by
  email or phone instead.
- **An app that is only a link.** Play removes apps that merely wrap a
  website with nothing app-like about them. SpotSwap installs, works
  full-screen and keeps its shell available offline, which is what the
  Trusted Web Activity route is for — but the site and the app must be
  verified as yours (step 5).

## Where to check the current rules

- [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk)
- [Testing requirements for new personal accounts](https://support.google.com/googleplay/android-developer/answer/14151465)
- [User-generated content](https://support.google.com/googleplay/android-developer/answer/9876937)
- [Account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111)
- [User data, and prominent disclosure](https://support.google.com/googleplay/android-developer/answer/10144311)
- [App access: credentials for reviewers](https://support.google.com/googleplay/android-developer/answer/15748846)
- [Payments](https://support.google.com/googleplay/android-developer/answer/9858738)
- [Data safety form](https://support.google.com/googleplay/android-developer/answer/10787469)
- [Adding a web app to Google Play](https://developers.google.com/codelabs/pwa-in-play)
