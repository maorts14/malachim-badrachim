# Admin tests

Run the browser-level component tests with `npm test` from `admin-panel`.

For the live Playwright scripts, set `QA_BROWSER_PATH` to a locally installed
Chromium-compatible browser when Playwright's bundled browser has not been
downloaded. On this Windows QA machine, Chrome at
`C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe` worked. Do not
mistake the missing bundled-browser message for an application test failure.

`dispatcher-accounts-recovery-live.mjs` intentionally defaults to the local
test server at `http://127.0.0.1:4174`. Keep that default for its held initial
directory request. Overriding it to the Docker dashboard at port 5173 caused
the mocked journey to stall; this is a harness-topology mismatch, not a
dashboard failure.

`ptt/` contains the live push-to-talk coverage. The synthetic-audio test is
opt-in because it requires a reachable LiveKit server and runs with its own
Node command rather than the browser test runner.
