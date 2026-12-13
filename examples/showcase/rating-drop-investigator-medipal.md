# Rating-drop investigation — medipal-product

Sample customer agent run against the live PlayPulse API. App: `com.practo.fabric` (IN/en).
Generated: 2026-12-13T22:56:05.918Z

## Current listing

- Title: Practo: Doctor Appointment App
- Score: 4.48711 (279694 ratings), version 6.48.10, installs 10,000,000+
- Store "updated" timestamp: 2026-12-08T11:44:06.000Z

## Listing history (what PlayPulse has observed)

Snapshots recorded: 1
Earliest: 2026-12-13T22:56:06.679Z · latest: 2026-12-13T22:56:06.679Z

> **Cold-start finding:** history snapshots only accrue when this app is fetched through PlayPulse, so a first investigation has little or no baseline. This run seeds a snapshot; weekly polling (free with ETag/304) builds the baseline that makes future change-vs-rating correlation possible.

## Field-level changes since 2026-09-14

No listing changes recorded in this window (see cold-start note above if the history is short).

## Newest 1-star reviews (n=50)

Dominant complaint terms: `doctor` ×20, `practo` ×16, `service` ×13, `worst` ×11, `time` ×11, `consultation` ×10, `appointment` ×9, `money` ×8, `bad` ×7, `experience` ×7

Date range in page: 2026-10-31 → 2026-12-11.

- (2026-12-11, v?) “they provided the worst doctor ever”
- (2026-12-10, v?) “my wife and i decided to take online consultation because we were both unwell and couldn't go to a clinic. turns out both the doctors - for…”
- (2026-12-10, v6.48.10) “Very disappointed with Practo's online consultation. I have had a cough with yellow mucus for 20 days, but my prescription says 2 days. Med…”

## Newest 2-star reviews (n=50)

Dominant complaint terms: `doctor` ×29, `practo` ×15, `consultation` ×12, `appointment` ×11, `available` ×10, `medicine` ×9, `should` ×9, `support` ×8, `call` ×8, `experience` ×7

Date range in page: 2025-08-02 → 2026-12-05.

- (2026-12-05, v?) “I just got my son's and my Medical Tests done through Practo. I must say, that - Practo being a 19yo company - I did NOT have that kind of …”
- (2026-11-22, v6.48.10) “Why do I need to add other patients (my family) details every time I book an appointment? why can't it be saved ?”
- (2026-11-20, v?) “I’ve had great experiences on Practo in the past, but tonight was awful. Around 4:00 AM, I urgently needed a doctor, and the one assigned t…”

## Verdict

No recorded listing change explains current low-star themes in this window. Treat the themes above as the investigation queue; keep the weekly snapshot poll running so the next drop has a baseline to diff against.

## Credits

Balance before: 500000 → after: 499997 (plan scale). History/changes calls cost 0; see telemetry.jsonl.
