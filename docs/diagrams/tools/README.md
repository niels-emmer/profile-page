# Excalidraw diagram tools

Vendored from the `excalidraw-diagrams` skill (`~/.config/opencode/skills/excalidraw-diagrams/scripts/`).
Re-copy the whole set after a skill update — these files are copies, not symlinks.

Zero-dependency Node (≥ 22), ESM. No npm install.

| script | does |
|---|---|
| `excalidraw.mjs` | library: `Diagram`, `buildFromSpec`, element constructors, palette, layout |
| `spec-to-diagram.mjs` | `*.diagram.json` → `*.excalidraw` (`--from -` stdin, `--out`) |
| `describe.mjs` | a diagram as a text digest (`--json` for machine use) |
| `validate.mjs` | structural check, exit 1 on errors (`--strict` to fail on warnings) |
| `local.mjs` | `detect` / `install` / `open` / `down` the local docker Excalidraw (not vendored — stays in the skill) |

```bash
node docs/diagrams/tools/spec-to-diagram.mjs docs/diagrams/src/request-path.diagram.json
node docs/diagrams/tools/validate.mjs docs/diagrams/request-path.excalidraw
node docs/diagrams/tools/describe.mjs docs/diagrams/request-path.excalidraw
npx -y @excalidraw/cli@1.4.0 render docs/diagrams/request-path.excalidraw --out docs/diagrams/request-path.svg
```

Full reference: the skill's `SKILL.md`, `references/schema.md`,
`references/patterns.md`, `references/tooling.md`.
