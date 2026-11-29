# OpenFlow 1.5.57 validation

Ships the repeated, stability-checked benchmark implementation documented in
release-1.5.56-validation.md. That intermediate build remained an unpublished
draft. Production measurement, worker, telemetry, scheduler and renderer code
are unchanged from the implementation tested with real CPU/GPU inference.

The immediate-start unit test now keeps its isolated Node 22 process alive with
an explicit three-second deadline while awaiting the intentionally unref'd app
background timer. Its finally block clears the deadline and disposes the service.
This fixes the test lifecycle only; the app still starts its check immediately.
The 19 targeted benchmark tests pass under Electron's bundled Node 22 with zero
cancellations. The full suite and all UI/package checks run again in Windows CI.

Real validation: verified CPU 7.055x; final GPU 92.451x and 91.007x, both verified
and about 1.575% apart. The fixed 5% block/MAD criteria were retained throughout.
Earlier inconsistent candidates remained provisional. Persistence, cache reuse,
version rechecks and preservation of verified results were checked with the
actual measured sample data through the production coordinator.

The release retains the same five asset types as published v1.5.55.

The complete 158-test suite also passed locally under the bundled Node 22 with zero failures and zero cancellations.
