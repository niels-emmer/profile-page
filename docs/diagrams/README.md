# Diagrams

Generated Excalidraw diagrams. Each one is **generated** from a script in
`src/`, never hand-edited in the browser — change the script and regenerate.

| diagram | shows | source |
|---|---|---|
| [signals.excalidraw](signals.excalidraw) | What the profile page emits and who receives it: human visitors, link unfurlers, search crawlers, LLMs/AI agents, contact apps, mail/PGP clients. | [`src/signals.mjs`](src/signals.mjs) |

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

`signals.mjs` lays out the scene by hand (top-down fan + mixed Helvetica titles
and Cascadia code notes) using the vendored helpers; it does not use the
declarative `*.diagram.json` spec builder.

## Editing rules

- Edit `src/*.mjs`, regenerate the `.excalidraw`, validate, render the `.svg`,
  and look at the rendered output before calling it done.
- Normal (Helvetica) font for titles; code (Cascadia) font for technical details.
- Diagram files stay plain JSON and are safe to commit; the rendered `.svg` is
  committed beside them because GitHub markdown cannot show `.excalidraw`.
