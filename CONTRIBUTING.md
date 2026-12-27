# Contributing

Use Node 22 or newer, Python 3.9 or newer and the pinned GUI declarations. Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test`. The shipping plugin runs directly from source.

For a desktop change, use a separate local test folder with two similarly named takes, a nested file, a still and a short video. Exercise a closed-panel launch, changing folders during playback, comparison, Stop during loading, and closing the tab. Check both compact and expanded layouts. Keep private messages and real project paths out of screenshots and fixtures.

Report failures with the OS, Desktop and plugin versions, file type, approximate size and shortest reproduction you can supply. Include expected and actual results. Do not attach private recordings, chat transcripts or credentials. Changes to executable paths, capabilities or persistent records need a migration and privacy review.

To package a committed revision, run `./scripts/package.sh`. It creates a ZIP and SHA256SUMS in `dist/` from Git HEAD.
