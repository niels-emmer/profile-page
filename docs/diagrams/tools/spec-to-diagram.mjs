#!/usr/bin/env node
// Declarative entry point: *.diagram.json -> *.excalidraw
//
//   node spec-to-diagram.mjs docs/diagrams/src/request-path.diagram.json
//   cat spec.json | node spec-to-diagram.mjs --from -
//
// --out <path>   write somewhere other than the spec's sibling .excalidraw
// --source <p>   the value recorded in customData.excalidrawGenerators.source
// --quiet        no stdout on success
//
// Vendored from the `excalidraw-diagrams` skill
// (~/.config/opencode/skills/excalidraw-diagrams/scripts/spec-to-diagram.mjs).
// Re-copy with the rest of scripts/ after a skill update.

import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { buildFromSpec } from "./excalidraw.mjs";

const argv = process.argv.slice(2);
const flags = new Map();
const positional = [];
const VALUE_FLAGS = new Set(["--from", "--out", "--source"]);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (VALUE_FLAGS.has(a)) {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      console.error(`spec-to-diagram: ${a} needs a value`);
      process.exit(2);
    }
    flags.set(a.slice(2), v);
    i++;
  } else if (a.startsWith("--")) {
    flags.set(a.slice(2), true);
  } else {
    positional.push(a);
  }
}

const input = flags.get("from") ?? positional[0];
if (!input) {
  console.error(
    "usage: spec-to-diagram.mjs <spec.diagram.json | --from -> [--out <file>] [--source <path>] [--quiet]",
  );
  process.exit(2);
}

const fromStdin = input === "-";
const raw = fromStdin
  ? readFileSync(0, "utf8")
  : readFileSync(resolve(input), "utf8");

let spec;
try {
  spec = JSON.parse(raw);
} catch (err) {
  console.error(`spec-to-diagram: ${input} is not valid JSON: ${err.message}`);
  process.exit(1);
}
if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
  console.error("spec-to-diagram: spec must be a JSON object");
  process.exit(1);
}
if (!Array.isArray(spec.nodes)) {
  console.error("spec-to-diagram: spec has no `nodes` array");
  process.exit(1);
}

// Default output: beside the diagram, not beside the spec. A spec under
// `docs/diagrams/src/` writes to `docs/diagrams/` — the repo layout in SKILL.md.
function defaultOutPath(specPath) {
  const dir = dirname(specPath);
  const target = basename(dir) === "src" ? dirname(dir) : dir;
  const name = basename(specPath)
    .replace(/\.diagram\.json$/, "")
    .replace(/\.json$/, "");
  return join(target, `${name}.excalidraw`);
}

const outPath = flags.get("out")
  ? resolve(flags.get("out"))
  : fromStdin
    ? null
    : resolve(defaultOutPath(resolve(input)));

const source =
  flags.get("source") ??
  (fromStdin ? null : relative(process.cwd(), resolve(input)) || input);

let scene;
try {
  scene = buildFromSpec(spec, { source });
} catch (err) {
  console.error(`spec-to-diagram: ${err.message}`);
  process.exit(1);
}

if (!outPath) {
  process.stdout.write(JSON.stringify(scene, null, 2) + "\n");
  process.exit(0);
}

writeFileSync(outPath, JSON.stringify(scene, null, 2) + "\n");
if (!flags.get("quiet"))
  console.log(
    `wrote ${relative(process.cwd(), outPath)} (${scene.elements.length} elements)`,
  );
