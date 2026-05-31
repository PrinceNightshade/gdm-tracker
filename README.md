# GDM Tracker

A PWA for managing **gestational diabetes** — carb-first meal logging, blood-glucose
tracking against doctor-set targets, and meal→glucose-response insights.

Forked from [meal-tracker](../meal-tracker) on 2026-05-31. See `CLAUDE.md` for the
full project guide, design decisions, and phase roadmap.

## Status
🚧 Early fork. Phase 0 (rebrand/scaffold) complete; carb-first reframe and the
glucose tab are next. Not yet deployed.

## Stack
Vanilla JS (ES modules) · Firebase (Auth + Firestore) · Service Worker PWA ·
GitHub Pages · Open Food Facts + USDA APIs. No build step.

## Local dev
Serve the directory with any static server, e.g.:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000. (Note: the SW registers at `/gdm-tracker/`, so for
full PWA behavior serve under that path or adjust during local testing.)
