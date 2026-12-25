#!/usr/bin/env node
// Structural check of a .excalidraw file. Exit 1 on errors, 0 on warnings only
// (unless --strict). Recognises both the released 0.18.x binding shape and the
// unreleased master shape, and reports which it found.
//
//   node validate.mjs docs/diagrams/request-path.excalidraw
//   node validate.mjs - --strict < file.excalidraw
//   node validate.mjs file.excalidraw --quiet   (print nothing unless it fails)
//
// Vendored from the `excalidraw-diagrams` skill
// (~/.config/opencode/skills/excalidraw-diagrams/scripts/validate.mjs).
// Re-copy with the rest of scripts/ after a skill update.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const argv = process.argv.slice(2);
const strict = argv.includes("--strict");
const quiet = argv.includes("--quiet");
const positional = argv.filter((a) => !a.startsWith("--"));
const input = positional[0];

if (!input) {
  console.error("usage: validate.mjs <file.excalidraw | -> [--strict] [--quiet]");
  process.exit(2);
}

const raw =
  input === "-"
    ? readFileSync(0, "utf8")
    : readFileSync(resolve(input), "utf8");

const errors = [];
const warnings = [];
const err = (m) => errors.push(m);
const warn = (m) => warnings.push(m);

let scene;
try {
  scene = JSON.parse(raw);
} catch (e) {
  console.error(`validate: not valid JSON: ${e.message}`);
  process.exit(1);
}
if (!scene || typeof scene !== "object" || Array.isArray(scene)) {
  console.log(
    `validate: ${input === "-" ? "(stdin)" : input}\n  ✖ the file is not a JSON object\n1 error, 0 warnings`,
  );
  process.exit(1);
}

// --- top level -------------------------------------------------------------
if (scene.type !== "excalidraw")
  err(`top-level type must be "excalidraw" (got ${JSON.stringify(scene.type)})`);
if (scene.version === undefined) warn("top-level version missing (app writes 2)");
else if (scene.version !== 2)
  warn(`top-level version is ${scene.version}; the app writes 2`);
if (scene.elements !== undefined && !Array.isArray(scene.elements))
  err("elements must be an array");
if (scene.appState !== undefined && (typeof scene.appState !== "object" || scene.appState === null))
  err("appState must be an object if present");
if (scene.files !== undefined && (typeof scene.files !== "object" || scene.files === null))
  err("files must be an object if present");

const elements = Array.isArray(scene.elements) ? scene.elements : [];
const live = elements.filter(
  (e) => e && typeof e === "object" && !e.isDeleted,
);
const byId = new Map();
for (const e of elements) {
  if (!e || typeof e !== "object" || Array.isArray(e)) {
    err("elements contains a non-object entry");
    continue;
  }
  if (!e.id) {
    err("element without an id");
    continue;
  }
  if (byId.has(e.id)) err(`duplicate element id: ${e.id}`);
  byId.set(e.id, e);
}

// --- constants -------------------------------------------------------------
const FILL_STYLES = new Set(["hachure", "cross-hatch", "solid", "zigzag"]);
const STROKE_STYLES = new Set(["solid", "dashed", "dotted"]);
const TEXT_ALIGNS = new Set(["left", "center", "right"]);
const VERTICAL_ALIGNS = new Set(["top", "middle", "bottom"]);
const ARROWHEADS = new Set([
  null,
  undefined,
  "arrow",
  "bar",
  "circle",
  "circle_outline",
  "triangle",
  "triangle_outline",
  "diamond",
  "diamond_outline",
  "dot",
  "crowfoot_one",
  "crowfoot_many",
  "crowfoot_one_or_many",
  "cardinality_one",
  "cardinality_many",
  "cardinality_one_or_many",
  "cardinality_exactly_one",
  "cardinality_zero_or_one",
  "cardinality_zero_or_many",
]);
const KNOWN_TYPES = new Set([
  "rectangle",
  "ellipse",
  "diamond",
  "text",
  "arrow",
  "line",
  "frame",
  "magicframe",
  "image",
  "freedraw",
  "embeddable",
  "iframe",
]);
const BASE_FIELDS = [
  "id",
  "type",
  "x",
  "y",
  "width",
  "height",
  "angle",
  "strokeColor",
  "backgroundColor",
  "fillStyle",
  "strokeWidth",
  "strokeStyle",
  "roundness",
  "roughness",
  "opacity",
  "seed",
  "version",
  "versionNonce",
  "isDeleted",
  "groupIds",
  "boundElements",
  "updated",
  "link",
  "locked",
];

let bindingShape = "none";

// Never throw on a malformed array: report it above and treat it as empty.
const boundOf = (el) =>
  Array.isArray(el?.boundElements) ? el.boundElements : [];

const isMasterBinding = (b) =>
  b && typeof b === "object" && "mode" in b && !("focus" in b);
const isLegacyBinding = (b) =>
  b && typeof b === "object" && "focus" in b && "gap" in b;

// --- per element -----------------------------------------------------------
for (const e of elements) {
  if (!e || typeof e !== "object" || Array.isArray(e)) continue; // reported by the id pass
  const at = `${e.type ?? "?"} ${e.id ?? "(no id)"}`;
  if (!KNOWN_TYPES.has(e.type)) err(`${at}: unknown element type`);
  for (const f of BASE_FIELDS)
    if (e[f] === undefined) warn(`${at}: missing base field "${f}" (the app defaults it)`);

  if (e.fillStyle !== undefined && !FILL_STYLES.has(e.fillStyle))
    err(`${at}: fillStyle ${JSON.stringify(e.fillStyle)} is not one of ${[...FILL_STYLES].join("/")}`);
  if (e.strokeStyle !== undefined && !STROKE_STYLES.has(e.strokeStyle))
    err(`${at}: strokeStyle ${JSON.stringify(e.strokeStyle)} is not one of ${[...STROKE_STYLES].join("/")}`);
  if (e.roughness !== undefined && ![0, 1, 2].includes(e.roughness))
    err(`${at}: roughness ${e.roughness} must be 0 (architect), 1 (artist) or 2 (cartoonist)`);
  if (e.sloppiness !== undefined)
    warn(`${at}: "sloppiness" is not a schema field — it is append-only UI state; use "roughness"`);
  if (e.opacity !== undefined && (e.opacity < 0 || e.opacity > 100))
    err(`${at}: opacity ${e.opacity} out of 0..100`);
  for (const f of ["seed", "versionNonce"]) {
    const v = e[f];
    if (v === undefined) continue;
    if (!Number.isInteger(v)) err(`${at}: ${f} must be an integer (got ${JSON.stringify(v)})`);
    else if (v < 0 || v >= 2 ** 31)
      err(`${at}: ${f} ${v} out of range [0, 2^31)`);
  }
  if (e.index !== undefined && e.index !== null && typeof e.index !== "string")
    warn(`${at}: index should be a fractional-index string or null`);

  if (e.type === "text") {
    if (typeof e.text !== "string") err(`${at}: text must be a string`);
    if (!Number.isFinite(e.fontSize) || e.fontSize <= 0)
      err(`${at}: fontSize must be a positive number`);
    if (![1, 2, 3, 5, 6, 7, 8, 9, 10].includes(e.fontFamily))
      warn(`${at}: fontFamily ${JSON.stringify(e.fontFamily)} is not a built-in id (1,2,3,5..10)`);
    if (e.textAlign !== undefined && !TEXT_ALIGNS.has(e.textAlign))
      err(`${at}: textAlign ${JSON.stringify(e.textAlign)} invalid`);
    if (e.verticalAlign !== undefined && !VERTICAL_ALIGNS.has(e.verticalAlign))
      err(`${at}: verticalAlign ${JSON.stringify(e.verticalAlign)} invalid`);
    if (e.containerId) {
      const c = byId.get(e.containerId);
      if (!c) err(`${at}: containerId ${e.containerId} does not exist`);
      else if (
        !boundOf(c).some((b) => b.id === e.id && b.type === "text")
      )
        err(`${at}: container ${e.containerId} does not list this text in boundElements (bound text will not follow the shape)`);
    }
  }

  if (e.type === "arrow" || e.type === "line") {
    if (!Array.isArray(e.points) || e.points.length < 2)
      err(`${at}: points must be an array of at least 2 [x,y] pairs`);
    else {
      for (const p of e.points)
        if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))
          err(`${at}: point ${JSON.stringify(p)} is not [x, y]`);
      const [p0] = e.points;
      if (Array.isArray(p0) && (p0[0] !== 0 || p0[1] !== 0))
        err(`${at}: points[0] must be [0, 0] (the app renormalises otherwise)`);
    }
    if (!ARROWHEADS.has(e.startArrowhead))
      err(`${at}: startArrowhead ${JSON.stringify(e.startArrowhead)} invalid`);
    if (!ARROWHEADS.has(e.endArrowhead))
      err(`${at}: endArrowhead ${JSON.stringify(e.endArrowhead)} invalid`);

    for (const [key, field] of [
      ["startBinding", "boundElements"],
      ["endBinding", "boundElements"],
    ]) {
      const b = e[key];
      if (!b) continue;
      if (isMasterBinding(b)) bindingShape = "master (fixedPoint/mode)";
      else if (isLegacyBinding(b)) bindingShape = "0.18.x (focus/gap)";
      else err(`${at}: ${key} is neither the 0.18.x shape {elementId, focus, gap} nor the master shape {elementId, fixedPoint, mode}`);
      if (!b.elementId) err(`${at}: ${key} has no elementId`);
      else if (!byId.has(b.elementId))
        err(`${at}: ${key} names ${b.elementId}, which does not exist`);
      else {
        const target = byId.get(b.elementId);
        if (!boundOf(target).some((x) => x.id === e.id && x.type === "arrow"))
          err(`${at}: ${key} target ${b.elementId} does not list this arrow in boundElements (binding will be dropped on load)`);
      }
      if (isLegacyBinding(b)) {
        if (!Number.isFinite(b.focus) || b.focus < -1 || b.focus > 1)
          err(`${at}: ${key}.focus ${b.focus} must be a number in [-1, 1]`);
        if (!Number.isFinite(b.gap) || b.gap <= 0)
          err(`${at}: ${key}.gap ${b.gap} must be > 0`);
      }
      if (b.fixedPoint !== undefined) {
        if (
          !Array.isArray(b.fixedPoint) ||
          b.fixedPoint.length !== 2 ||
          !b.fixedPoint.every(Number.isFinite)
        )
          err(`${at}: ${key}.fixedPoint must be [xRatio, yRatio]`);
      }
      if (b.mode !== undefined && !["inside", "orbit", "skip"].includes(b.mode))
        err(`${at}: ${key}.mode ${JSON.stringify(b.mode)} invalid`);
    }
  }

  if (e.frameId) {
    const f = byId.get(e.frameId);
    if (!f) err(`${at}: frameId ${e.frameId} does not exist`);
    else if (f.type !== "frame" && f.type !== "magicframe")
      err(`${at}: frameId ${e.frameId} points at a ${f.type}, not a frame`);
  }

  if (e.boundElements !== undefined && !Array.isArray(e.boundElements) && e.boundElements !== null)
    err(`${at}: boundElements must be an array or null`);
  for (const b of boundOf(e))
    if (!byId.has(b.id))
      warn(`${at}: boundElements lists ${b.id}, which does not exist`);
}

// --- reverse reciprocity ----------------------------------------------------
// The per-element loop checks arrow/text -> shape. The other direction matters
// too: a shape listing an arrow that does not bind back to it is a binding the
// app silently drops.
for (const e of elements) {
  if (!e || typeof e !== "object") continue;
  for (const b of boundOf(e)) {
    if (!b || typeof b !== "object") continue;
    const target = byId.get(b.id);
    if (!target) continue; // already warned above
    const at = `${e.type ?? "?"} ${e.id ?? "(no id)"}`;
    if (b.type === "arrow") {
      const back = [target.startBinding, target.endBinding].some(
        (x) => x && typeof x === "object" && x.elementId === e.id,
      );
      if (!back)
        err(`${at}: boundElements lists arrow ${b.id}, but that arrow does not bind to ${e.id} (binding will be dropped on load)`);
    } else if (b.type === "text") {
      if (target.containerId !== e.id)
        err(`${at}: boundElements lists text ${b.id}, but its containerId is ${JSON.stringify(target.containerId ?? null)}, not ${e.id} (the text will not follow the shape)`);
    }
  }
}

// --- summary ---------------------------------------------------------------
const report = [
  `validate: ${input === "-" ? "(stdin)" : input}`,
  `elements: ${elements.length} (live ${live.length})`,
  `binding shape: ${bindingShape}`,
];
for (const m of errors) report.push(`  ✖ ${m}`);
for (const m of warnings) report.push(`  ⚠ ${m}`);
report.push(
  `${errors.length} error${errors.length === 1 ? "" : "s"}, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`,
);

if (!quiet || errors.length) console.log(report.join("\n"));
if (errors.length || (strict && warnings.length)) process.exit(1);
