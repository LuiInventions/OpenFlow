# OpenFlow 1.5.53 validation

Parakeet model Info now renders its speed bar from the same measured value as the
number. Reference ranges use a lighter segment from the lower to upper estimate;
while measuring, the track stays empty. Parakeet and the API reference share a
100x real-time scale, capped visually at 100x while retaining the exact number.
Live benchmark events update the number and bar together.

The CPU/GPU row ends with a small `(Speed)` label matching Multilingual's green
in both themes. The label stays on the same line at 820 and 720 pixel widths.

Existing settings/control, GPU and automatic benchmark integration checks pass.
Checks cover range segments, CPU/GPU measured widths, values above the visual
maximum, live updates, theme color equality and same-line layout. Light/Dark
screenshots were inspected. Windows CI runs all unit/integration checks and
verifies the packaged files, both installers, update metadata and checksums.
The release retains the same five asset types as v1.5.52.
