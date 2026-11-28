# OpenFlow 1.5.54 validation

Adds a model-style information button at the upper right of Parakeet Models.
Hovering or focusing it displays an 11px tooltip: "A compatible NVIDIA graphics
card is required to run Parakeet on your GPU." The tooltip overlays the UI;
it does not resize the card, replace its contents or change the selected device.
The unavailable-device reason remains on the CPU/GPU switch so it does not
produce a second native tooltip over the information button.

Includes the speed-bar and green `(Speed)` label fixes documented in
release-1.5.53-validation.md. These changes ship together in v1.5.54.

The existing production benchmark/UI integration check verifies tooltip text,
initially hidden state, hover and keyboard focus, disappearance on leaving,
unchanged card height/device, accessible description and viewport fit in both
themes at 820 and 720 pixel widths. Screenshots were visually checked. CI also
runs all unit and existing integration checks, builds both installers, and
verifies packaged source/audio files, update metadata and checksums.
The release retains the same five asset types as v1.5.52.
