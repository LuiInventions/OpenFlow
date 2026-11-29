# OpenFlow 1.5.61 validation

Base: v1.5.60, commit 2348ea90de125b14f5079b1846a41b74517a4f50,
in a fresh OpenFlow-1.5.61-clean checkout.

## GPT-Transcribe details

The normal/details views previously contained separate buttons, and clicking
toggled a persistent pin. GPT-Transcribe now has one button at a fixed position.
Both content views share the same grid area and reserve their maximum height,
so hovering does not move the button or recenter the onboarding dialog. Hovering
opens details; leaving the button closes them. Clicking does not pin the panel.
Keyboard focus can expose the same details via focus-visible.

Disabled styling applies only to the content views, leaving the shared info
button at its normal opacity and color. GPT selection still requires a verified
key in both the renderer and production IPC.

The production API-key integration uses actual mouse movement and clicks for
three consecutive hover/open/leave/close cycles in settings and onboarding,
with and without a working key (12 cycles). It verifies leaving into the card's
body, no pin after clicking, stable button coordinates and element identity,
greyed content, normal button appearance, and blocked selection without a key.

## CPU/GPU typography

The previous check only compared font weight. Reproduction confirmed weight 600
for both values but different selected/unselected text colors. Both values now
use weight 700 and the same foreground color regardless of selection. Nested
Measuring labels and animated dots explicitly inherit the complete value font
and color.

The benchmark integration compares the rendered CPU/GPU font family, weight,
size, line height, spacing, and color, including every nested Measuring span.
An additional 16-case Light/Dark, 820/720 pixel, CPU/GPU, measured/measuring layout
inspection verifies matching styles, centered switch placement, no overlap,
and no clipping. Screenshots were visually inspected.

164 unit tests and the settings, GPU, API-key, and benchmark integration checks
pass locally. Provider checks use synthetic keys and mocked responses. Local
Electron uses --no-sandbox in the managed environment.

Both NSIS installers, packaged application sources, web archive, full installer
payload, update metadata, and checksums are verified before publishing. The five
asset names match v1.5.60 with the version updated; remote SHA-256 digests are
compared with the local release files.
