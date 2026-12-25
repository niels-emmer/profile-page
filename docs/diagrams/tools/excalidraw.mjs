#!/usr/bin/env node
// Excalidraw scene builder — zero-dependency ESM library.
// Target: the released Excalidraw 0.18.x file format (FILE_VERSION = 2).
// Field reference: the skill's references/schema.md; patterns: references/patterns.md.
//
// Vendored from the `excalidraw-diagrams` skill
// (~/.config/opencode/skills/excalidraw-diagrams/scripts/excalidraw.mjs).
// Re-copy with the rest of scripts/ after a skill update.

import { randomBytes } from "node:crypto";

export const FILE_VERSION = 2;
export const GENERATOR = "excalidraw-diagrams@1";

export const FONT_FAMILY = {
  virgil: 1,
  helvetica: 2,
  cascadia: 3,
  excalifont: 5,
  nunito: 6,
  "lilita-one": 7,
  "comic-shanns": 8,
  "liberation-sans": 9,
  assistant: 10,
};
export const DEFAULT_FONT = FONT_FAMILY.excalifont;

export const STROKE_WIDTHS = { thin: 1, medium: 2, bold: 4 };

// Excalidraw's own colour family: a saturated stroke + a light tint fill.
export const PALETTE = {
  neutral: { stroke: "#1e1e1e", fill: "transparent" },
  grey: { stroke: "#495057", fill: "#f1f3f5" },
  blue: { stroke: "#1971c2", fill: "#e7f5ff" },
  green: { stroke: "#2f9e44", fill: "#ebfbee" },
  red: { stroke: "#e03131", fill: "#fff5f5" },
  amber: { stroke: "#f08c00", fill: "#fff4e6" },
  violet: { stroke: "#6741d9", fill: "#f3f0ff" },
  teal: { stroke: "#0c8599", fill: "#e3fafc" },
};

// Kind -> Excalidraw primitive. roundness `{type: 3}` is ADAPTIVE_RADIUS.
const SHAPE_KINDS = {
  box: { type: "rectangle", roundness: null },
  pill: { type: "rectangle", roundness: { type: 3 } },
  ellipse: { type: "ellipse", roundness: null },
  diamond: { type: "diamond", roundness: null },
};

// Layout constants (px).
export const NODE_WIDTH = 200;
export const NODE_HEIGHT = 80;
export const NODE_MIN_WIDTH = 200;
export const NODE_MAX_WIDTH = 360;
export const NODE_GAP = 60;
export const RANK_GAP = 120;
export const FRAME_PAD = 28;
export const FRAME_TOP_PAD = 52;
export const MARGIN = 40;
export const FONT_SIZE = 20;
export const EDGE_FONT_SIZE = 16;
export const NOTE_FONT_SIZE = 16;

const ID_ALPHABET =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

export function newId(len = 16) {
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return out;
}

// seed / versionNonce are plain integers in [0, 2**31) in Excalidraw.
export function randomInt() {
  return randomBytes(4).readUInt32BE(0) % 2 ** 31;
}

export function measureText(text, fontSize = FONT_SIZE) {
  const lines = String(text ?? "").split("\n");
  const lineHeight = 1.25;
  const widest = Math.max(...lines.map((l) => l.length), 1);
  return {
    width: Math.ceil(widest * fontSize * 0.55),
    height: Math.ceil(lines.length * fontSize * lineHeight),
  };
}

export function baseElement(overrides = {}) {
  return {
    id: newId(),
    type: "rectangle",
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roundness: null,
    roughness: 0,
    opacity: 100,
    seed: randomInt(),
    version: 1,
    versionNonce: randomInt(),
    index: null,
    isDeleted: false,
    groupIds: [],
    frameId: null,
    boundElements: [],
    updated: Date.now(),
    link: null,
    locked: false,
    ...overrides,
  };
}

export function textElement(opts) {
  const {
    text,
    x = 0,
    y = 0,
    fontSize = FONT_SIZE,
    fontFamily = DEFAULT_FONT,
    containerId = null,
    textAlign = "center",
    verticalAlign = "middle",
    strokeColor = "#1e1e1e",
    id,
    width,
    height,
  } = opts;
  const size = measureText(text, fontSize);
  return baseElement({
    id: id ?? newId(),
    type: "text",
    x: Math.round(x),
    y: Math.round(y),
    width: width ?? size.width,
    height: height ?? size.height,
    text: String(text ?? ""),
    originalText: String(text ?? ""),
    fontSize,
    fontFamily,
    textAlign,
    verticalAlign,
    containerId,
    autoResize: true,
    lineHeight: 1.25,
    strokeColor,
  });
}

/**
 * A diagram builder: add nodes / edges / frames, then `.toJSON()` lays the graph
 * out and returns a complete `.excalidraw` scene object.
 */
export class Diagram {
  constructor({ direction = "LR", position = null, fontSize = FONT_SIZE } = {}) {
    this.direction = direction; // "LR" | "TT" | "grid"
    this.position = position; // explicit coordinates when set (manual layout)
    this.fontSize = fontSize;
    this.nodes = [];
    this.edges = [];
    this.frames = [];
    this.loose = [];
    this._seq = 0;
  }

  _id(prefix) {
    const taken = new Set([
      ...this.nodes.map((n) => n.id),
      ...this.edges.map((e) => e.id),
      ...this.frames.map((f) => f.id),
    ]);
    let id;
    do {
      this._seq += 1;
      id = `${prefix}-${this._seq}`;
    } while (taken.has(id));
    return id;
  }

  node(opts = {}) {
    const label = opts.label ?? opts.id ?? "";
    const note = opts.note ? String(opts.note) : "";
    const full = note ? `${label}\n${note}` : label;
    const size = measureText(full, this.fontSize);
    const kind = opts.kind ?? "box";
    // A diamond inscribes half the area of its box: a rectangle of w x h fits
    // inside a rhombus of W x H only when w/W + h/H <= 1, so the label needs
    // about twice the box a rectangle would take.
    const slackX = kind === "diamond" ? 0 : 48;
    const slackY = kind === "diamond" ? 30 : 40;
    const factor = kind === "diamond" ? 2 : 1;
    const width =
      opts.width ??
      Math.min(
        NODE_MAX_WIDTH + (factor === 2 ? 200 : 0),
        Math.max(NODE_MIN_WIDTH, size.width * factor + slackX),
      );
    const height =
      opts.height ?? Math.max(NODE_HEIGHT, size.height * factor + slackY);
    const node = {
      id: opts.id ?? this._id("n"),
      kind: opts.kind ?? "box",
      label,
      text: full,
      color: opts.color ?? "neutral",
      style: opts.style ?? "solid",
      x: opts.x,
      y: opts.y,
      pinned: Number.isFinite(opts.x) && Number.isFinite(opts.y),
      width,
      height,
    };
    this.nodes.push(node);
    return node;
  }

  edge(from, to, opts = {}) {
    const edge = {
      id: opts.id ?? this._id("e"),
      from: typeof from === "string" ? from : from.id,
      to: typeof to === "string" ? to : to.id,
      label: opts.label ?? null,
      style: opts.style ?? "solid",
      color: opts.color ?? "neutral",
      strokeWidth: opts.strokeWidth ?? STROKE_WIDTHS.medium,
      unbound: Boolean(opts.unbound),
      head: opts.head ?? "arrow",
    };
    this.edges.push(edge);
    return edge;
  }

  frame(opts = {}) {
    const members = (opts.nodes ?? opts.members ?? []).map((n) =>
      typeof n === "string" ? n : n.id,
    );
    const frame = {
      id: opts.id ?? this._id("f"),
      label: opts.label ?? opts.name ?? "",
      color: opts.color ?? "grey",
      members,
    };
    this.frames.push(frame);
    return frame;
  }

  text(opts = {}) {
    const el = {
      text: String(opts.text ?? ""),
      x: opts.x ?? 0,
      y: opts.y ?? 0,
      fontSize: opts.fontSize ?? this.fontSize,
      color: opts.color ?? "neutral",
    };
    this.loose.push(el);
    return el;
  }

  /** A spec with any pinned node is manual: those keep x/y, the rest grid. */
  _manual() {
    return this._pinnedManual === true;
  }

  _applyLayout() {
    // `position` and per-node x/y are both explicit pins. Resolve position
    // first so it counts as pinned for this pass (and only for this pass —
    // the pins are recorded on the node, never inferred from the coordinates
    // a previous layout wrote).
    if (this.position) {
      for (const n of this.nodes) {
        const p = this.position[n.id];
        if (p) {
          n.x = p.x;
          n.y = p.y;
          n.pinned = true;
        }
      }
    }
    this._pinnedManual = this.nodes.some((n) => n.pinned);

    // Loose text keeps a hand-placed position; anything at the origin is lifted
    // above the diagram in every layout branch (grid and manual included).
    if (this.loose.length) {
      for (const t of this.loose) {
        const m = measureText(t.text, t.fontSize);
        if (t.y === 0) t.y = -m.height - 24;
      }
    }

    if (this._pinnedManual) {
      // Mixed manual/automatic: place unpinned nodes on a grid below.
      const pinned = this.nodes.filter((n) => n.pinned);
      let rowY = pinned.length
        ? Math.max(...pinned.map((n) => n.y + n.height)) + RANK_GAP
        : MARGIN;
      let cursorX = MARGIN;
      for (const n of this.nodes) {
        if (n.pinned) continue;
        n.x = cursorX;
        n.y = rowY;
        cursorX += n.width + NODE_GAP;
      }
      return;
    }

    if (this.direction === "grid") {
      const cols = Math.ceil(Math.sqrt(this.nodes.length)) || 1;
      let rowY = MARGIN;
      for (let i = 0; i < this.nodes.length; i += cols) {
        const row = this.nodes.slice(i, i + cols);
        const rowH = Math.max(...row.map((n) => n.height));
        let x = MARGIN;
        for (const n of row) {
          n.x = x;
          n.y = rowY + (rowH - n.height) / 2;
          x += n.width + NODE_GAP;
        }
        rowY += rowH + RANK_GAP;
      }
      return;
    }

    const columns = this._ranks();
    const byId = new Map(this.nodes.map((n) => [n.id, n]));
    const horizontal = this.direction !== "TT";

    // A rank is a column (LR) or a row (TT): members stack along the cross
    // axis, the rank advances along the main axis.
    const stackDepth = (col) =>
      col.reduce((sum, id) => sum + byId.get(id).height, 0) +
      NODE_GAP * Math.max(col.length - 1, 0);
    const rankWidth = (col) => Math.max(...col.map((id) => byId.get(id).width));
    const rankDepth = (col) =>
      Math.max(...col.map((id) => byId.get(id).height)) * 1;
    const rankSpan = (col) =>
      col.reduce((sum, id) => sum + byId.get(id).width, 0) +
      NODE_GAP * Math.max(col.length - 1, 0);

    if (horizontal) {
      const maxDepth = Math.max(...columns.map(stackDepth), 0);
      let x = MARGIN;
      for (const col of columns) {
        let y = MARGIN + (maxDepth - stackDepth(col)) / 2;
        for (const id of col) {
          const n = byId.get(id);
          n.x = x + (rankWidth(col) - n.width) / 2;
          n.y = y;
          y += n.height + NODE_GAP;
        }
        x += rankWidth(col) + RANK_GAP;
      }
    } else {
      const maxSpan = Math.max(...columns.map(rankSpan), 0);
      let y = MARGIN;
      for (const col of columns) {
        let x = MARGIN + (maxSpan - rankSpan(col)) / 2;
        const depth = rankDepth(col);
        for (const id of col) {
          const n = byId.get(id);
          n.x = x;
          n.y = y + (depth - n.height) / 2;
          x += n.width + NODE_GAP;
        }
        y += depth + RANK_GAP;
      }
    }
    for (const n of this.nodes) {
      n.x = Math.round(n.x);
      n.y = Math.round(n.y);
    }
  }

  /** DFS back-edge removal -> Kahn topological order -> longest-path ranks. */
  _ranks() {
    const ids = this.nodes.map((n) => n.id);
    const adj = new Map(ids.map((id) => [id, []]));
    const inc = new Map(ids.map((id) => [id, []]));
    for (const e of this.edges) {
      if (!adj.has(e.from) || !adj.has(e.to) || e.from === e.to) continue;
      adj.get(e.from).push(e.to);
      inc.get(e.to).push(e.from);
    }
    const state = new Map(ids.map((id) => [id, 0]));
    const backEdges = new Set();
    const visit = (u) => {
      state.set(u, 1);
      for (const v of adj.get(u)) {
        if (state.get(v) === 1) backEdges.add(`${u}->${v}`);
        else if (state.get(v) === 0) visit(v);
      }
      state.set(u, 2);
    };
    for (const id of ids) if (state.get(id) === 0) visit(id);

    const indeg = new Map(ids.map((id) => [id, 0]));
    for (const [u, vs] of adj)
      for (const v of vs)
        if (!backEdges.has(`${u}->${v}`)) indeg.set(v, indeg.get(v) + 1);

    const queue = ids.filter((id) => indeg.get(id) === 0);
    const topo = [];
    while (queue.length) {
      const u = queue.shift();
      topo.push(u);
      for (const v of adj.get(u)) {
        if (backEdges.has(`${u}->${v}`)) continue;
        indeg.set(v, indeg.get(v) - 1);
        if (indeg.get(v) === 0) queue.push(v);
      }
    }
    for (const id of ids) if (!topo.includes(id)) topo.push(id);

    const rankOf = new Map(ids.map((id) => [id, 0]));
    for (const u of topo) {
      for (const v of adj.get(u)) {
        if (backEdges.has(`${u}->${v}`)) continue;
        rankOf.set(v, Math.max(rankOf.get(v), rankOf.get(u) + 1));
      }
    }

    const ranks = [];
    for (const id of ids) {
      const r = rankOf.get(id);
      while (ranks.length <= r) ranks.push(new Set());
      ranks[r].add(id);
    }
    const present = ranks.filter((r) => r.size).map((r) => [...r]);

    // Order within each rank by the barycentre of predecessors in the previous
    // rank (two passes), keeping insertion order as the tie-break. Each rank
    // ends up as an ordered array and that array is what the layout places.
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 1; r < present.length; r++) {
        const prev = present[r - 1];
        const idx = new Map(prev.map((id, i) => [id, i]));
        const self = new Map(present[r].map((id, i) => [id, i]));
        const bary = (id) => {
          const preds = (inc.get(id) ?? []).filter((p) => idx.has(p));
          if (!preds.length) return Number.POSITIVE_INFINITY;
          return preds.reduce((sum, p) => sum + idx.get(p), 0) / preds.length;
        };
        present[r].sort((a, b) => {
          const ma = bary(a);
          const mb = bary(b);
          if (ma !== mb) return ma - mb;
          return self.get(a) - self.get(b);
        });
      }
    }
    return present;
  }

  toJSON({ source = null } = {}) {
    this._applyLayout();
    const byId = new Map(this.nodes.map((n) => [n.id, n]));
    const elements = [];
    const customData = source
      ? { excalidrawGenerators: { source, generator: GENERATOR } }
      : { excalidrawGenerators: { generator: GENERATOR } };
    const tag = (el, extra = null) => ({
      ...el,
      customData: extra ? { ...customData, ...extra } : { ...customData },
    });

    // Frames first so they sit behind everything.
    const frameRects = [];
    for (const f of this.frames) {
      const members = f.members.map((id) => byId.get(id)).filter(Boolean);
      if (!members.length) continue;
      const minX = Math.min(...members.map((n) => n.x));
      const minY = Math.min(...members.map((n) => n.y));
      const maxX = Math.max(...members.map((n) => n.x + n.width));
      const maxY = Math.max(...members.map((n) => n.y + n.height));
      const rect = {
        id: f.id,
        x: minX - FRAME_PAD,
        y: minY - FRAME_TOP_PAD,
        width: maxX - minX + FRAME_PAD * 2,
        height: maxY - minY + FRAME_PAD + FRAME_TOP_PAD,
      };
      frameRects.push({ frame: f, rect, members });
    }
    for (const { frame: f, rect } of frameRects) {
      const tone = PALETTE[f.color] ?? PALETTE.grey;
      elements.push(
        tag(
          baseElement({
            id: f.id,
            type: "frame",
            name: f.label || null,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            strokeColor: tone.stroke,
            backgroundColor: "transparent",
          }),
        ),
      );
    }
    const frameOf = new Map();
    for (const { frame: f, members } of frameRects)
      for (const m of members) frameOf.set(m.id, f.id);

    // Nodes (shape + bound label).
    const nodeEl = new Map();
    for (const n of this.nodes) {
      const kind = SHAPE_KINDS[n.kind] ?? SHAPE_KINDS.box;
      const tone = PALETTE[n.color] ?? PALETTE.neutral;
      const shape = baseElement({
        id: n.id,
        type: kind.type,
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        strokeColor: tone.stroke,
        backgroundColor: n.kind === "ellipse" || n.kind === "diamond" || n.kind === "box" || n.kind === "pill" ? tone.fill : "transparent",
        roundness: kind.roundness,
        strokeStyle: n.style,
        frameId: frameOf.get(n.id) ?? null,
      });
      const shapeTagged = tag(shape);
      const size = measureText(n.text, this.fontSize);
      const label = tag(
        textElement({
          text: n.text,
          x: n.x + (n.width - size.width) / 2,
          y: n.y + (n.height - size.height) / 2,
          fontSize: this.fontSize,
          containerId: n.id,
          strokeColor: tone.stroke,
        }),
      );
      shapeTagged.boundElements = [{ type: "text", id: label.id }];
      nodeEl.set(n.id, shapeTagged);
      elements.push(shapeTagged, label);
    }

    // Edges.
    const detourY =
      Math.max(...this.nodes.map((n) => n.y + n.height), 0) + 60;
    for (const e of this.edges) {
      const from = byId.get(e.from);
      const to = byId.get(e.to);
      if (!from || !to) continue;
      const tone = PALETTE[e.color] ?? PALETTE.neutral;
      const route = edgeRoute({ from, to, nodes: this.nodes, detour: detourY });
      // A detour is bound too: `excalidraw check` flags an arrow that touches a
      // shape without a binding, and the bound polyline keeps its routed points.
      const bound = !e.unbound;
      const arrow = baseElement({
        id: e.id,
        type: "arrow",
        x: Math.round(route.p1.x),
        y: Math.round(route.p1.y),
        width: route.width,
        height: route.height,
        strokeColor: tone.stroke,
        strokeStyle: e.style,
        strokeWidth: e.strokeWidth,
        // A polyline detour must stay sharp: rounded corners on a 4-point path
        // look like a mistake.
        roundness: route.polyline ? null : { type: 2 },
        points: route.points,
        lastCommittedPoint: null,
        startBinding: bound ? { elementId: from.id, focus: 0, gap: 5 } : null,
        endBinding: bound ? { elementId: to.id, focus: 0, gap: 5 } : null,
        startArrowhead: null,
        endArrowhead: e.head,
        elbowed: false,
      });
      const arrowTagged = tag(arrow);
      if (bound) {
        const src = nodeEl.get(from.id);
        if (src)
          src.boundElements = [
            ...(src.boundElements ?? []),
            { type: "arrow", id: arrow.id },
          ];
        const dst = nodeEl.get(to.id);
        if (dst)
          dst.boundElements = [
            ...(dst.boundElements ?? []),
            { type: "arrow", id: arrow.id },
          ];
      }
      elements.push(arrowTagged);
      if (e.label) {
        // Deliberately NOT bound to the arrow: Excalidraw repositions a bound
        // label onto the line itself, where the stroke collides with the glyphs
        // on export. An unbound label keeps the offset we place it at.
        const size = measureText(e.label, EDGE_FONT_SIZE);
        const horizontal =
          route.polyline || Math.abs(route.p2.x - route.p1.x) >= Math.abs(route.p2.y - route.p1.y);
        const label = tag(
          textElement({
            text: e.label,
            x: horizontal
              ? route.labelAnchor.x - size.width / 2
              : route.labelAnchor.x + 10,
            y: horizontal
              ? route.labelAnchor.y - size.height - 6
              : route.labelAnchor.y - size.height / 2,
            fontSize: EDGE_FONT_SIZE,
            textAlign: "center",
            verticalAlign: "middle",
            strokeColor: tone.stroke,
          }),
          // How `describe.mjs` knows which free text is this edge's label: a
          // detour label sits at the detour's midpoint, not the bbox midpoint.
          { edgeLabelFor: arrow.id },
        );
        elements.push(label);
      }
    }

    // Loose text.
    for (const t of this.loose) {
      const tone = PALETTE[t.color] ?? PALETTE.neutral;
      elements.push(
        tag(
          textElement({
            text: t.text,
            x: t.x,
            y: t.y,
            fontSize: t.fontSize,
            textAlign: "left",
            verticalAlign: "top",
            strokeColor: tone.stroke,
          }),
        ),
      );
    }

    // A frame owns everything inside its box: an element that sits on a frame
    // without its frameId is an inconsistent scene (`excalidraw check` reports
    // it as an error). Assign every unowned element whose centre falls inside a
    // frame to the smallest such frame. The frame's own members already carry it.
    const frameEls = elements.filter((e) => e.type === "frame");
    if (frameEls.length) {
      const anchorOf = (el) => {
        if (Array.isArray(el.points) && el.points.length >= 2) {
          // middle of the path by length, not the bbox centre: a detour's bbox
          // centre can be inside a frame the path only passes under.
          const abs = el.points.map((p) => [el.x + p[0], el.y + p[1]]);
          let total = 0;
          for (let i = 1; i < abs.length; i++)
            total += Math.hypot(abs[i][0] - abs[i - 1][0], abs[i][1] - abs[i - 1][1]);
          let walked = 0;
          for (let i = 1; i < abs.length; i++) {
            const seg = Math.hypot(abs[i][0] - abs[i - 1][0], abs[i][1] - abs[i - 1][1]);
            if (walked + seg >= total / 2) {
              const t = seg === 0 ? 0 : (total / 2 - walked) / seg;
              return [
                abs[i - 1][0] + (abs[i][0] - abs[i - 1][0]) * t,
                abs[i - 1][1] + (abs[i][1] - abs[i - 1][1]) * t,
              ];
            }
            walked += seg;
          }
        }
        return [el.x + (el.width ?? 0) / 2, el.y + (el.height ?? 0) / 2];
      };
      for (const el of elements) {
        if (el.type === "frame") continue;
        const [cx, cy] = anchorOf(el);
        let best = null;
        for (const f of frameEls) {
          if (
            cx >= f.x &&
            cx <= f.x + f.width &&
            cy >= f.y &&
            cy <= f.y + f.height &&
            (!best || f.width * f.height < best.width * best.height)
          )
            best = f;
        }
        if (best) el.frameId = best.id;
      }
    }

    // Frames (added above) can push the bounding box above the margin: shift
    // the whole scene so nothing starts at a negative coordinate.
    const minX = Math.min(...elements.map((e) => e.x));
    const minY = Math.min(...elements.map((e) => e.y));
    const dx = minX < MARGIN ? MARGIN - minX : 0;
    const dy = minY < MARGIN ? MARGIN - minY : 0;
    if (dx || dy) {
      for (const e of elements) {
        e.x += dx;
        e.y += dy;
      }
    }

    return {
      type: "excalidraw",
      version: FILE_VERSION,
      source: "https://excalidraw.com",
      elements,
      appState: { viewBackgroundColor: "#ffffff", gridSize: null },
      files: {},
    };
  }
}

export function centre(n) {
  return { x: n.x + n.width / 2, y: n.y + n.height / 2 };
}

/** Where the ray centre -> towards leaves the node's bounding box. */
export function boundaryPoint(n, towards) {
  const c = centre(n);
  const dx = towards.x - c.x;
  const dy = towards.y - c.y;
  if (!dx && !dy) return c;
  const hw = n.width / 2;
  const hh = n.height / 2;
  const tx = dx === 0 ? Infinity : hw / Math.abs(dx);
  const ty = dy === 0 ? Infinity : hh / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/**
 * Straight segment between two shapes, or — when that segment would cut through
 * a third shape — a 4-point orthogonal detour below the row. Returns points
 * relative to the arrow's own x/y (first point [0, 0]).
 */
export function edgeRoute({ from, to, nodes, detour }) {
  const c1 = centre(from);
  const c2 = centre(to);
  const p1 = boundaryPoint(from, c2);
  const p2 = boundaryPoint(to, c1);
  const dx = Math.round(p2.x - p1.x);
  const dy = Math.round(p2.y - p1.y);
  const crosses = segmentHitsOtherNode(nodes, from, to);
  const labelAnchor = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  if (!crosses)
    return {
      p1,
      p2,
      points: [
        [0, 0],
        [dx, dy],
      ],
      width: Math.abs(dx),
      height: Math.abs(dy),
      labelAnchor,
      polyline: false,
    };
  const detourY = detour;
  const dy1 = Math.round(detourY - p1.y);
  const points = [
    [0, 0],
    [0, dy1],
    [dx, dy1],
    [dx, dy],
  ];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    p1,
    p2,
    points,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    labelAnchor: { x: p1.x + dx / 2, y: detourY },
    polyline: true,
  };
}

function segmentHitsOtherNode(nodes, from, to) {
  const c1 = centre(from);
  const c2 = centre(to);
  for (const n of nodes) {
    if (n.id === from.id || n.id === to.id) continue;
    // Sample the segment; skip endpoints' own neighbourhood.
    for (let i = 1; i < 10; i++) {
      const t = i / 10;
      const x = c1.x + (c2.x - c1.x) * t;
      const y = c1.y + (c2.y - c1.y) * t;
      if (
        x > n.x + 6 &&
        x < n.x + n.width - 6 &&
        y > n.y + 6 &&
        y < n.y + n.height - 6
      )
        return true;
    }
  }
  return false;
}

/**
 * Build a scene from a declarative spec. Field reference: SKILL.md, and
 * references/schema.md for the element schema it emits.
 * spec: { title?, direction?, layout?, nodes: [], edges: [], groups?, text? }
 */
export function buildFromSpec(spec, { source = null } = {}) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec))
    throw new Error("spec must be a JSON object");
  if (!Array.isArray(spec.nodes)) throw new Error("spec has no `nodes` array");

  const seen = new Set();
  for (const n of spec.nodes) {
    if (!n || typeof n !== "object") throw new Error("every node must be an object");
    if (!n.id) throw new Error("node without an `id`");
    if (seen.has(n.id)) throw new Error(`duplicate node id: ${n.id}`);
    seen.add(n.id);
  }
  for (const e of spec.edges ?? []) {
    if (!seen.has(e.from))
      throw new Error(`edge ${e.from} -> ${e.to}: unknown node "${e.from}"`);
    if (!seen.has(e.to))
      throw new Error(`edge ${e.from} -> ${e.to}: unknown node "${e.to}"`);
  }
  for (const g of spec.groups ?? []) {
    for (const id of g.nodes ?? g.members ?? [])
      if (!seen.has(id))
        throw new Error(`group "${g.id ?? g.label}": unknown node "${id}"`);
  }

  const direction =
    spec.direction === "TT" || spec.layout === "vertical"
      ? "TT"
      : spec.layout === "grid"
        ? "grid"
        : "LR";
  const d = new Diagram({ direction });
  for (const n of spec.nodes ?? [])
    d.node({
      id: n.id,
      label: n.label ?? n.id,
      kind: n.kind ?? "box",
      color: n.color ?? "neutral",
      note: n.note,
      style: n.style,
      width: n.width,
      height: n.height,
      x: n.x,
      y: n.y,
    });
  for (const g of spec.groups ?? [])
    d.frame({
      id: g.id,
      label: g.label ?? g.id,
      members: g.nodes ?? g.members ?? [],
      color: g.color ?? "grey",
    });
  for (const e of spec.edges ?? [])
    d.edge(e.from, e.to, {
      label: e.label,
      style: e.style,
      color: e.color,
      unbound: e.unbound,
    });
  for (const t of spec.text ?? [])
    d.text({
      text: t.text,
      x: t.x,
      y: t.y,
      fontSize: t.fontSize,
      color: t.color,
    });
  return d.toJSON({ source });
}
