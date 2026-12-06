# 0002: Vendored uPlot for Live Charts and Hand-Rolled Canvas Sparklines

- **Status**: accepted

We vendor `uPlot` (pinned `1.6.x` IIFE build + CSS + MIT license in `vendor/`) for the main Live tab time-series chart, and use lightweight hand-rolled `<canvas>` sparklines in the sidebar and Overview tiles. Chart stroke, fill, grid, and threshold colours are read from CSS custom properties (`--ac`, `--ac2`, `--ok`, `--warn`, `--crit`, `--fg`, `--mut`, `--ln`) at draw time and re-applied whenever the user switches between Olive Night and Amber Sun.

## Considered Options

- **uPlot + hand-rolled sparklines (chosen)**: `uPlot` renders tens of thousands of points on `<canvas>` smoothly on low-end laptops, includes cursor crosshair, zoom, and time-axis formatting, and works offline via a single `<script>` tag with no bundler.
- **100% hand-rolled `<canvas>` main chart**: Rejected because re-implementing time-axis tick formatting, cursor hit-testing, and window zoom/pan cleanly risks bugs before the 11 Dec 2026 demo.
- **Chart.js / ECharts**: Rejected due to larger bundle size and heavier per-frame overhead during 5 s live streaming across many channels.
