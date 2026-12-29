# ABD Life – Android app

Adithya's daily plan on the phone: wake-to-sleep timeline, office-day changes (late, leave, holiday),
habits, top 3, tasks with rescheduling, quick inputs, Money (EMIs, loans, extra-payment calculator),
Learn (AI course at your own pace, data analyst to data scientist path)
and the Knowledge Vault. Same data as the ABCD Planner on claude.ai and @abdplanner_bot on Telegram.

## How it is built
- `www/index.html` – the whole app (HTML, CSS, JS). Edit this file for changes.
- Capacitor 7 wraps it as an Android app (`android/`).
- Every push to `main` builds the APK on GitHub Actions (free) and publishes it under **Releases**.
- `keys/debug.keystore` keeps the signing key the same, so a new build installs over the old one.

## Install on the phone
1. GitHub app or browser › this repo › Releases › latest › download `ABD-Life-1.0.N.apk`.
2. Open it. Android asks to allow installs from this source once: allow it.
3. Open ABD Life. In Telegram send `/pair` to @abdplanner_bot and type the 6-digit code.

## Security
- The app talks only to the abd-bot Supabase function. It holds a device key; only its hash is stored on the server.
- `/unpair` in Telegram disconnects every phone.
- Keep voter data and official records out of the app; office follow-ups are reminders only.
