# Diagrams

Generated Excalidraw diagrams. Each one is **generated** from a script in
`src/`, never hand-edited in the browser — change the script and regenerate.

| diagram | shows | source |
|---|---|---|
| [signals.excalidraw](signals.excalidraw) | What the profile page emits and who receives it: human visitors, link unfurlers, search crawlers, LLMs/AI agents, contact apps, mail/PGP clients. Embedded in the top-level README (`signals.svg`). | [`src/signals.mjs`](src/signals.mjs) |

## Regenerating

Tooling is vendored from the `excalidraw-diagrams` skill in
[`tools/`](tools) (re-copy the set after a skill update).

```bash
node docs/diagrams/src/signals.mjs > docs/diagrams/signals.excalidraw
node docs/diagrams/tools/validate.mjs docs/diagrams/signals.excalidraw
node docs/diagrams/tools/describe.mjs docs/diagrams/signals.excalidraw
npx -y @excalidraw/cli@1.4.0 check docs/diagrams/signals.excalidraw
npx -y @excalidraw/cli@1.4.0 render docs/diagrams/signals.excalidraw --out docs/diagrams/signals.svg
```

`signals.mjs` lays out the scene by hand using the vendored low-level helpers
(`baseElement`, `textElement`, `measureText`, `PALETTE`, `FONT_FAMILY`); it does
not use the declarative `*.diagram.json` spec builder. That is deliberate: the
spec builder's automatic layered layout cannot do a 6-wide fan or mixed
title/code fonts.

## Design options — `signals.mjs`

Keep these stable unless the change is intentional; they are what make the
picture look the way it does.

| Option | Value |
|---|---|
| Canvas orientation | **landscape**; 6-column row `6 × 250 px + 5 × 30 px gap = 1650 px`, margins 60 → 1650×510 |
| Composition | **emitter above, destinations below** in one horizontal row; the emitter sits centred over the row's middle gap |
| Connectors | **elbowed bus** (not straight fan arrows): trunk from the emitter bottom centre → shared horizontal bus (`BUS_Y = APP_Y + APP_H + 70`) → vertical drop into each destination top centre. Each arrow: `elbowed: true`, `roundness: { type: 2 }`, `startBinding` `{ focus: 0, gap: 4, fixedPoint: [0.5, 1] }`, `endBinding` `{ focus: 0, gap: 4, fixedPoint: [0.5, 0] }`; overlapping trunk/bus segments read as one line |
| Fonts | **normal** (`FONT_FAMILY.helvetica = 2`) for titles and the app name; **code** (`FONT_FAMILY.cascadia = 3`) for technical details (paths, headers, formats) |
| Type scale | app title 22 / node title 20 / code notes 14 px; line step 22 px |
| Colour | `PALETTE.blue` for the emitter and connectors; `PALETTE.green` for the audience boxes; code notes in `PALETTE.neutral.stroke`; white canvas |
| Boxes | rounded rectangles (`roundness: { type: 3 }`); emitter 480×120 at `APP_Y = 60`; audiences 250×180 at `ROW_Y = 390`, 30 px gap; vertical padding balanced (title at +44, code at +92) |
| Text binding | node titles are **bound** text (`containerId` + `boundElements`); the code-font notes and the emitter's code note are **free** text centred inside the box (Excalidraw allows one bound text per container) |
| Provenance | every element carries `customData.excalidrawGenerators = { source: "docs/diagrams/src/signals.mjs", generator }` — a file that names a generator must not be hand-edited |
| No site-specific text | the diagram is a **repo artefact**: generic wording only ("Profile page", "one SQLite DB · one admin editor"). No domain, owner name, or personal detail |

## Editing rules

- Edit `src/*.mjs`, regenerate the `.excalidraw`, validate, render the `.svg`,
  and look at the rendered output before calling it done.
- Normal (Helvetica) font for titles; code (Cascadia) font for technical details.
- `excalidraw check` must report **0 issues**; a finding is a bug in the
  generator, not a warning to live with.
- Diagram files stay plain JSON and are safe to commit; the rendered `.svg` is
  committed beside them because GitHub markdown cannot show `.excalidraw`.
- A change to a diagram invalidates any README embed of its `.svg` only if the
  picture's meaning changes — re-read the alt text when you regenerate it.
