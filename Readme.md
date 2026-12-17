# Bhopal Green Corridor

A 3D traffic and emergency-ambulance simulation of a schematic Bhopal road network, built with three.js and Vite.

- Indian left-hand traffic: cars, auto-rickshaws, two-wheelers and BCLL buses that queue at signals without overlapping
- Six signalised junctions with live Low / Medium / Jammed congestion
- A 108 ambulance with emergency mode: signals ahead turn green, traffic pulls over, and the ambulance overtakes
- Manual signal control, per-junction clearance, a driver cab view with SOS requests, mission KPIs and congestion-aware routing
- Three camera modes plus click-to-inspect junction views

## Run it

```bash
npm install
npm run dev      # open the printed local URL
```

Other commands:

```bash
npm run build    # production build into dist/
npm run simtest  # headless simulation checks (overlaps, turns, signal priority, routing)
```

## Controls

| Key | Action |
|---|---|
| `1` / `2` / `3` | Command overview / ambulance follow / next-junction preview |
| `D` | Dispatch or recall the ambulance |
| `E` | Toggle emergency mode |

The road layout is schematic, not surveyed map data.
