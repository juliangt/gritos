/**
 * ONE place to point every example at YOUR appId (issue #442 follow-up).
 *
 * The default below is the DEV FIXTURE appId from `.env.example` — the same
 * value the SPA uses under `npm run dev` in this repository — so an example
 * tab and a dev-app tab can share a swarm namespace for testing (use
 * different room names to keep conversations apart).
 *
 * If your `.env` carries a different `VITE_TRYSTERO_APP_ID`, change the
 * line below to THAT value and every example (headless and widget alike)
 * picks it up — no other edits needed. Ship a real embed with your OWN
 * appId instead: different appIds can never discover each other, which is
 * what keeps your rooms yours.
 *
 * Loaded by every recipe's HTML before the example code runs. Read with
 * bracket access (`globalThis['GRITOS_SDK_APP_ID']`) so the plain-JS
 * recipes stay `--checkJs`-clean.
 */
globalThis['GRITOS_SDK_APP_ID'] = 'bebf21e4-20ea-4626-9e88-f450626b6b8e/gritos-dev'
