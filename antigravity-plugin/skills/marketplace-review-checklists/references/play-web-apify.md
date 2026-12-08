# Google Play, Web/Firebase/Workers & Apify Store Checklist

1. **Google Play & F-Droid Android Apps:**
   - `applicationId` must use production domain (`com.<product>` / `uk.co.northfieldsoftware.*`, never `com.example.*`).
   - `./gradlew testDebugUnitTest lintRelease assembleRelease` passes with 0 fatal lint errors; every button, back-navigation, rotation, and empty-state screen works offline without `NullPointerException` / ANR.
   - Privacy Policy URL & developer contact match `Northfield Software LTD` (`developer-profile.json`), and Data Safety declarations match actual SDK/permission usage.
2. **Firebase & Cloudflare Web Apps:**
   - `firestore.rules` must never allow unauthenticated wildcard writes (`allow write: if true`).
   - All routes, deep-link refreshes, and interactive calculators/exports pass Playwright E2E with 0 `pageerror` and 0 HTTP 4xx/5xx.
3. **Apify Store Actors:**
   - `.actor/actor.json` and `.actor/input_schema.json` are valid JSON with clear `title`, `description`, `prefill`/`default` values so a 1-click "Start" run in Apify Console succeeds out-of-the-box without crashing on empty optional fields.
   - `Actor.fail()` / structured dataset error output is used cleanly instead of raw unhandled stack traces on target timeouts or 403s.
