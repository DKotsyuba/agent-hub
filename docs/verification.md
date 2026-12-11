# Agent Hub verification

Browser checks, native client checks, isolated producer fixtures and installed-service qualification are separate kinds of evidence. A passing check never implies publication, installation or service activation.

## Checks

- `npm run typecheck` and `npm run build` verify the frontend.
- The WebdriverIO browser regression (`npm run test:browser`) covers navigation, whole-row hover/click targets, full content-area details with nested Back and browser Back/Forward, retained filters/tabs/scroll/focus, clipboard failure handling and stale-observation labels. It runs at 1440x900 and 1100x720, in light and dark themes, with keyboard focus and 200% root text.
- A standalone axe-core scan checks WCAG A/AA contrast and accessibility in the rendered states.
- The History API must receive no per-event writes during the scroll/focus regression.
- The unmodified shadcn/ui component hashes recorded in `shadcn-provenance.json` must not change.
- The native shell is covered by its Rust tests plus `scripts/native-ipc-check.mjs` (reviewed current-source reads) and `scripts/native-ui-check.mjs` (isolated fixtures); see the README for prerequisites. Native IPC is never mocked in those checks.

## Reproduction

Use the prepared dependencies and explicit browser/driver paths documented in `scripts/browser-support.mjs`. Run `npm run typecheck`, `npm run build`, `npm run preview`, then `npm run test:browser` in another terminal. The preview binds only `127.0.0.1:4173`. Test artifacts, browser profiles and logs go below `<tmp-root>/agent-hub`; the test must not download browsers or use a personal browser profile.

## Limits

- Fixture and browser results do not establish live-service qualification. Installed-source reads need reviewed producer activation and explicit observer grants.
- A screen-reader session remains unverified.
- Evidence belongs to the exact source and artifact identity that was tested; record that identity with any result you report.
