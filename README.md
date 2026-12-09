# PlantDeck

A local-first visual indoor plant library, care calendar, watering tracker, and growth photo journal for Obsidian. Organize your houseplants by room, log watering, fertilizing, repotting, and pest care in one click, and keep everything stored as clean, portable Markdown notes.

![PlantDeck Library](https://raw.githubusercontent.com/fjordor-dev/plantdeck/main/assets/library.png)

## Features

- **Visual Plant Grid & Compact List:** Browse your indoor plants as a responsive photo grid or compact list, sort by next watering, recently watered, room, or name, and collapse the entire filter bar with one click (`Filters`).
- **Room Pills & Safety Filters:** Filter instantly by care status (`Needs water`, `Soon`, `Fertilize`, `Repot`), custom rooms (add new rooms on the fly via `+ Room`), light level, and **Pet & child safety** (`Safe` / `Toxic`).
- **One-Click Care & Batch Watering:** Log watering, fertilizing, or repotting from the detail sidebar, tap the quick-water button directly on any plant card, or use the room-aware **Water all due** button.
- **Watering Snooze:** Soil still moist? Postpone watering by a configurable number of days (`+2d`) without overwriting your `last_watered` history.
- **Seasonal Care Logic:** Optional winter watering pace multiplier (Nov–Feb) to prevent overwatering during dark months, plus an automatic winter pause for fertilizing alerts.
- **Monthly Care Calendar:** View overdue alerts, projected watering and fertilizing dates, and completed care history in a month grid, with one-click care actions per day.
- **Growth Photo Timeline:** Capture dated growth photos per plant, browse them in a thumbnail strip, switch the cover image anytime, and automatically embed them in the plant's Care Log. All saved images are automatically compressed to **<= 50 KB**.
- **Quick Care & Pest Log:** Log pruning, misting, pest treatments, leaf cleaning, propagation, or custom notes directly from the sidebar with a recent-history preview.
- **Zero-Config Species Search & Preview:** Search plants via **iNaturalist** with no API key required (or optionally use your own **Flora Codex** API key), preview and edit the generated YAML before creating a note, or add plants 100% offline.
- **Daily Note Mirroring & Bilingual Schemas:** Optionally mirror care actions to today's Daily Note (supporting nested `YYYY/MM/` folders) and choose between English or Swedish YAML property keys.

## Screenshots

### Monthly Care Calendar
Track overdue plants, upcoming watering and fertilizing schedules, and completed care logs day by day.

![PlantDeck Calendar](https://raw.githubusercontent.com/fjordor-dev/plantdeck/main/assets/calendar.png)

### Search & Preview Before Creating
| Zero-Config Plant Search (iNaturalist / Flora Codex) | Preview & Edit YAML Before Saving |
| :---: | :---: |
| ![Find Plant](https://raw.githubusercontent.com/fjordor-dev/plantdeck/main/assets/find-plant.png) | ![Preview Plant Note](https://raw.githubusercontent.com/fjordor-dev/plantdeck/main/assets/preview.png) |

## Installation

### Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](../../releases).
2. Create a folder at `<your-vault>/.obsidian/plugins/plantdeck/`.
3. Copy the three files into that folder.
4. Reload Obsidian and enable **PlantDeck** under **Settings -> Community plugins**.

## Privacy, Networking & Offline Use

PlantDeck is local-first and sends **no vault contents, personal notes, care logs, photos, or telemetry** to any external service. Online features are strictly user-initiated and can be turned off completely via **Settings -> PlantDeck -> Enable online search & image downloads**.

| Destination | Purpose |
| --- | --- |
| `api.inaturalist.org` | Default user-initiated plant species search (no API key required) |
| `inaturalist-open-data.s3.amazonaws.com` / `static.inaturalist.org` | Preview photos and optional local image downloads from iNaturalist results |
| `api.floracodex.com` | Optional plant species search only when a personal Flora Codex API key is configured |

- **Image download protection:** Downloaded images are validated against supported image signatures (JPEG, PNG, WebP, GIF), capped at 3 MiB before processing, and compressed locally to `<= 50 KB`.
- **API key security:** Optional Flora Codex API keys are stored using Obsidian's built-in `SecretStorage` when available.

---

## Part of the Deck Suite

A collection of local-first visual library and workflow plugins for Obsidian — vibe-coded with AI assistance.

- **[ReadDeck](https://github.com/fjordor-dev/readdeck)** — Visual book library & built-in EPUB reader
- **[WatchDeck](https://github.com/fjordor-dev/watchdeck)** — Visual movie & TV series library
- **[SpinDeck](https://github.com/fjordor-dev/spindeck)** — Visual music library & listening log
- **[RecipeDeck](https://github.com/fjordor-dev/recipedeck)** — Visual recipe library & kitchen companion
- **[PlantDeck](https://github.com/fjordor-dev/plantdeck)** — Visual indoor plant library & care tracker
- **[GameDeck](https://github.com/fjordor-dev/gamedeck)** — Visual video game library & play log
- **[CollectDeck](https://github.com/fjordor-dev/collectdeck)** — Local-first collection catalog & custom database
- **[HealthDeck](https://github.com/fjordor-dev/healthdeck)** — Local-first personal health journal & medical log
- **[ConfigDeck](https://github.com/fjordor-dev/configdeck)** — Plugin notes, profiles, secret scrubber, diffs & portable vault snapshots
