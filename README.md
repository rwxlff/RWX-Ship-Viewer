# RWX Ship Viewer

![Version](https://img.shields.io/badge/version-1.1.0-blue.svg)
![License](https://img.shields.io/badge/license-MIT-green.svg)
![Chrome Web Store](https://img.shields.io/badge/chrome-web%20store-orange.svg)

> Browse the complete Star Citizen ship catalog with detailed specifications, prices, media, 3D models and buy locations, directly on the RSI website.

---

## Overview

RWX Ship Viewer is a Chrome extension that adds a ship browser straight into robertsspaceindustries.com. Open it with the toolbar button, the floating button or a keyboard shortcut and get specs, prices, images and 3D models for the whole fleet without leaving the page.

### Key Features

- Complete ship catalog with live data and automatic updates
- Multi-currency pricing in USD, EUR and GBP, plus in-game aUEC prices
- Media galleries with high-resolution photos grouped by category and official promotional videos
- Technical specifications: dimensions, speed, cargo, crew and performance data
- Component lists for avionics, propulsion, weapons, shields, power plants and coolers, including the planned loadouts of concept ships
- A custom 3D holo viewer built from each ship's own model, with an STL export for 3D printing
- Buy locations with in-game aUEC prices
- Loaner ships matrix
- Development history timeline for each ship
- CCU price history with recurring sale windows and optional alerts
- Favorites, smart filtering, search history and customizable columns
- Executive Hangar Timer
- Keyboard shortcut (`Ctrl+Shift+S`) and a customizable floating button

---

## Screenshots

| Main View | Media Gallery | Ship Details |
|-----------|--------------|---------------|
| <img width="237" height="148" alt="1" src="https://github.com/user-attachments/assets/0b9c806a-c7c8-496f-bf18-73d38e91e808" /> | <img width="237" height="148" alt="2" src="https://github.com/user-attachments/assets/a910bf9d-acc9-455e-941b-344caf008d19" /> | <img width="237" height="148" alt="3" src="https://github.com/user-attachments/assets/2872c763-299a-4b6e-a1a1-d42cdf298250" />

| Executive Hangar Timer | Holo Viewer | CCU Availability History |
|------------------|---------------|--------------|
| <img width="237" height="148" alt="4" src="https://github.com/user-attachments/assets/d0654be8-7a57-4c60-8564-668619894b43" /> | <img width="237" height="148" alt="5" src="https://github.com/user-attachments/assets/9653e40c-a8a6-442d-a1ef-19b4e791783a" /> | <img width="237" height="148" alt="6" src="https://github.com/user-attachments/assets/039784aa-d4d7-439f-a63e-ed6609edeba7" />

---

## Installation

### From Chrome Web Store (Recommended)

1. Visit the [Chrome Web Store page](https://chromewebstore.google.com/detail/rwx-ship-viewer/cgjpinccclodgcfpclndkgekpfplmkek)
2. Click **Add to Chrome**
3. Confirm the permissions
4. Done. Open the viewer from the toolbar button, the floating button or the keyboard shortcut

### Manual Installation (Development)

1. Download or clone this repository:
   ```bash
   git clone https://github.com/rwxlff/RWX-Ship-Viewer.git
   ```
2. Open Chrome and go to `chrome://extensions/`
3. Enable **Developer mode** (toggle in the top-right corner)
4. Click **Load unpacked**
5. Select the project folder
6. The extension is now installed

---

## Usage

### Opening the Ship Viewer

- **Floating button:** click the floating ship icon on the page.
- **Keyboard shortcut:** press `Ctrl+Shift+S` (Windows/Linux) or `Cmd+Shift+S` (Mac).
- **Extension popup:** click the extension icon in the toolbar, then **Open RWX Ship Viewer**.

### Navigation

1. Browse the full ship list.
2. Search by name, manufacturer or type, with a history of your recent searches.
3. Filter by manufacturer, type, status and currency.
4. Sort by any column by clicking its header.
5. Choose which columns to show, without collapsing the ships you have expanded.
6. Mark favorites with the star in the first column; the header shows how many you have saved.
7. Expand any ship row to see its full breakdown, media, 3D model and development history.

### Executive Hangar Timer

Tracks the Executive Hangar availability cycle:

- Closed phase (120 min)
- Open phase (60 min)
- Reset phase (5 min)

Controls let you nudge the timer by five minutes to sync it with the game, or reset it to the default cycle.

---

## Features in Detail

### Ship Information

Each ship includes basic info (name, manufacturer, type, focus, production status), dimensions and mass, cargo and crew, speed and acceleration, maneuverability, hull and shield durability, fuel tanks, and hangar/pad requirements.

### Components

A full breakdown of avionics (radar, computers, power plants, coolers, shield generators), propulsion (fuel intakes, fuel tanks, quantum drives, thrusters) and weaponry (weapons, turrets, missiles). For concept ships with no in-game loadout yet, the planned hardpoints are read from the Star Citizen wiki.

### Pricing

- USD, EUR and GBP real-money prices with live conversion
- Standard and warbond prices with an automatic savings calculation
- In-game aUEC prices and the buy locations where each ship is sold
- CCU price history, with a chart of the recurring windows when a ship has historically gone on sale, and optional alerts

### Media Gallery

- High-resolution photos grouped by category (official, in-game, whitebox, concept), with a tag shown next to each image
- A lightbox with navigation, zoom and pan, and drag-to-scroll thumbnails
- Official promotional videos, matched to the ship by title

### 3D Holo Viewer

A custom viewer built from the ship's own 3D model:

- Orbit, zoom and pan, with auto-rotate
- Wireframe and X-ray modes and a holographic ground grid
- On-model measurements using the real length, beam and height
- Fullscreen, and a screenshot copied straight to the clipboard
- Adjustable brightness, contrast, saturation, transparency, color and edge glow, saved for every model
- Export the model as an STL file for 3D printing

### Development History

For ships that have one, a timeline of the ship's development (most recent first) and, where available, a credits tab, taken from the Star Citizen wiki.

---

## Privacy & Security

**RWX Ship Viewer does not collect, store on a server, or transmit any personal data.**

- All settings and cached data stay locally in your browser
- No tracking, analytics or telemetry
- No account required
- Open source and transparent

**Data sources:**
- Roberts Space Industries (RSI) — ship specifications, prices, images and 3D model files
- UEX Corp — in-game aUEC prices and buy locations
- Star Citizen community wiki — additional specifications, components, photos and development history
- YouTube — links to each ship's official promotional videos
- GitHub — the project's own public data files

For full details, see the [Privacy Policy](https://github.com/rwxlff/RWX-Ship-Viewer/blob/main/PRIVACY_POLICY.md).

---

## Technical Details

### Built With

- Vanilla JavaScript, no frameworks
- Chrome Extension Manifest V3
- Three.js for 3D rendering, with OpenCTM and LZMA decoders for the ship models
- Browser storage for local settings and caching
- Fetch API for data requests

### Permissions

- `activeTab` — acts on the current tab only when you open the viewer
- `storage` — saves your settings and caches data locally
- `scripting` — opens the viewer on the current RSI tab in response to a user action
- Host permissions — read public game data from the sources listed above; no personal data is accessed

### Performance

- Ship and price data are cached locally for faster loading
- Images, media and 3D models are loaded on demand

---

## Project Structure

```
RWX-Ship-Viewer/
├── manifest.json           # Extension configuration
├── background.js           # Service worker (data requests, commands)
├── content.js              # Injects the viewer scripts into the page
├── popup.html              # Extension popup interface
├── popup.js                # Popup logic
├── timer.js                # Executive Hangar Timer
├── ship-viewer.js          # Main viewer application
├── holo3d.js               # Custom 3D holo viewer
├── uex-api.js              # UEX Corp integration (aUEC prices, buy locations)
├── scwiki-api.js           # Star Citizen wiki integration
├── lib/                    # Third-party libraries for the 3D viewer
│   ├── three.min.js        # Three.js
│   ├── ctm.js              # OpenCTM decoder
│   ├── lzma.js             # LZMA decoder
│   ├── LICENSE-openctm.txt
│   └── LICENSE-lzma.txt
├── icons/                  # Extension icons
│   ├── icon16.png
│   ├── icon32.png
│   ├── icon48.png
│   └── icon128.png
├── README.md               # This file
├── LICENSE                 # MIT License
└── PRIVACY_POLICY.md       # Privacy Policy
```

---

## Contributing

Contributions are welcome.

### Reporting Bugs

1. Check whether the bug is already in [Issues](https://github.com/rwxlff/RWX-Ship-Viewer/issues).
2. If not, open a new issue with a clear description, steps to reproduce, expected vs actual behavior, your browser version and OS, and screenshots if applicable.

### Suggesting Features

Open an issue with the `enhancement` label and describe the feature and its benefits, with examples or mockups if possible.

### Pull Requests

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/your-feature`
3. Commit your changes
4. Push the branch and open a Pull Request

---

## Changelog

### Version 1.1.0

- Custom 3D holo viewer built from each ship's own model, with orbit/zoom/pan, auto-rotate, wireframe and X-ray modes, a holographic ground grid, on-model measurements, fullscreen, adjustable appearance, a clipboard screenshot and STL export for 3D printing
- Photo galleries sourced from RSI and the community wiki, grouped by category, with a lightbox and drag-to-scroll thumbnails
- Components for concept ships, read from the wiki when no in-game loadout exists
- Development history timeline, with a credits tab where available
- CCU price history with recurring sale windows and optional alerts
- Favorites counter, customizable columns that keep expanded ships open, and a styled search history
- Official promotional videos matched to each ship by title
- Interface and performance refinements

### Version 1.0.0

- Initial release: ship catalog, multi-currency pricing (USD, EUR, GBP, aUEC), media galleries, technical specifications and components, buy locations, loaner matrix, search and filtering, favorites, Executive Hangar Timer, customizable floating button and keyboard shortcut

---

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

### Third-Party Data

- Ship data: Cloud Imperium Games / Roberts Space Industries
- Price data: courtesy of [UEX Corp](https://uexcorp.space/)
- Wiki data: the Star Citizen community wiki

**Disclaimer:** This extension is a fan-made tool and is not affiliated with, endorsed by, or connected to Cloud Imperium Games or Roberts Space Industries. Star Citizen, Squadron 42, Roberts Space Industries and Cloud Imperium are registered trademarks of Cloud Imperium Rights LLC.

---

## Acknowledgments

- Cloud Imperium Games, for creating Star Citizen
- UEX Corp and the Star Citizen community wiki, for maintaining comprehensive ship data
- The Star Citizen community, for feedback and support

---

## Contact

- Developer: Roger Wolff
- GitHub: [@rwxlff](https://github.com/rwxlff)
- Email: rwxlff-sv@gmail.com

---

## Star History

<a href="https://www.star-history.com/#rwxlff/RWX-Ship-Viewer&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=rwxlff/RWX-Ship-Viewer&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=rwxlff/RWX-Ship-Viewer&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=rwxlff/RWX-Ship-Viewer&type=date&legend=top-left" />
 </picture>
</a>

---

<div align="center">

Made for the Star Citizen community

[Back to Top](#rwx-ship-viewer)

</div>
