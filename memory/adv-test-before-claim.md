---
key: barcode-wms::behaviour-test-before-claim
topic: behaviour-test-before-claim
scope: barcode-wms
status: live
level: confirmed
date: 2026-11-28
---
Every new behaviour ships with a test that exercises the real module with a fake clock, an in-memory store and stubbed externals, and its output goes into the PR body before the work is reported. "The existing suite passes" is not evidence for behaviour the suite never covered; say so and add the test.

Evidence: 2026-11-28 PR #14 (random poll interval, quiet hours) was first reported with only the pre-existing tests; Dat asked "Test kỹ chưa?". The added `mercari-watcher/tests/test-schedule.mjs` (11 cases) then had to be written against the real code, and the quiet-hours predicate had to move into an exportable module to be testable at all.
