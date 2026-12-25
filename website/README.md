# MAGIDA — Enterprise Landing Website

Standalone marketing and product launch website for **MAGIDA Commerce OS**, built with React, Vite, TypeScript, Tailwind CSS, GSAP ScrollTrigger, Lenis, and Three.js.

## Brand Color System

| Token | HEX | Usage |
| :--- | :--- | :--- |
| MAGIDA Red | `#D91E2A` | Primary brand mark pillar, active badges, primary CTA gradient start |
| MAGIDA Red Deep | `#9E111B` | High-contrast hover / shadow accents |
| MAGIDA Red Ember | `#F0323E` | Luminous dark-surface highlights |
| Sun Orange | `#FF7A1A` | Primary illumination, scroll rail beam, CTA gradient finish |
| Sun Orange Glow | `#FF9E3D` | Dark-canvas telemetry eyebrows and optical specular edges |
| Obsidian Void | `#090807` | Cinematic dark hero, RailwayScroll story, AI Agent theater, footer |
| Warm Alabaster | `#FAF8F5` | Editorial light product showcase, segments, access paths, FAQ |
| Ink Espresso | `#14110F` | Primary light-canvas typography |

## Development & Build

```bash
cd website
npm install
npm run dev       # http://localhost:5175
npm run build     # Type-check + production bundle in website/dist
npm run preview   # Preview built bundle on http://localhost:4175
```

## Configuration

Set `VITE_APP_URL` in `website/.env` to point the Web App, Setup Wizard, Sign In, and Android APK CTAs at a custom MAGIDA Hub deployment (defaults to `https://magida-production.up.railway.app`).
