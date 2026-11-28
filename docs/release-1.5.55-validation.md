# OpenFlow 1.5.55 validation

Ships the speed-bar/green label changes described in release-1.5.53-validation.md
and the Parakeet Models GPU requirements tooltip in release-1.5.54-validation.md.
Those intermediate versions remained unpublished drafts; v1.5.55 delivers all
three UI changes together.

The existing GPU integration check now scopes its no-hardware-details assertion
to the description copy and separately checks the hidden NVIDIA tooltip. The
previous whole-card text assertion also included hidden text, contradicting the
new information button. The full GPU UI/IPC check passes locally. The tooltip
hover/focus, appearance, size/device preservation, speed updates and layout were
verified in both themes at 820/720 widths with inspected screenshots.
CI runs all unit/integration checks and verifies both installers, packaged files,
update metadata and checksums. The five release asset types match v1.5.52.
