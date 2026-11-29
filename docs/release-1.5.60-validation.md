# OpenFlow 1.5.60 validation

Based on v1.5.59 (3ad521723140cd540bf848d1bd15edc041414268) in a fresh
OpenFlow-1.5.60-clean checkout.

Parakeet Models uses font weight 600 for both CPU and GPU speed values, including
the nested Measuring label and animated dots. The device switch spans both grid
rows and aligns to the vertical center of the entire box. Speed labels retain
their separate full-width row.

GPT-Transcribe's info buttons remain interactive without a saved/verified key.
The card and its specifications stay greyed out, and model selection retains
its verified-key requirement. The production renderer/IPC check physically clicks
the info button in settings and onboarding, checks the displayed reference
specifications and disabled selection, and closes the details again.

An isolated Electron layout inspection covers Light/Dark, 820/720 pixel widths,
CPU/GPU selection, and measuring/measured states (16 combinations). Both values
have computed font weight 600, the switch center matches the box center exactly,
and there is no clipping or overlap with the speed labels. Screenshots were
visually inspected. The existing benchmark UI integration also passes, including
dot animation, reduced motion, device switching, and compact-window layouts.

Both standard NSIS installers are built. Packaged sources are compared with the
checkout; the full installer's payload and the web installer's archive are
extracted and verified. Release filenames match v1.5.59 with the version updated.
Update metadata and SHA-256 checksums are checked before publication, and GitHub
asset digests are compared with the local files.
