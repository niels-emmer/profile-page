#!/usr/bin/env node
// Signals emitted by the profile page — the emitter sits just above a
// horizontal row of audiences, connected by an orthogonal bus (elbowed
// arrows): a short trunk down from the emitter, one horizontal line, then a
// vertical drop into each audience.
//
// Regenerate:
//   node docs/diagrams/src/signals.mjs > docs/diagrams/signals.excalidraw

import {
  FILE_VERSION,
  GENERATOR,
  FONT_FAMILY,
  PALETTE,
  baseElement,
  textElement,
  measureText,
  newId,
} from "../tools/excalidraw.mjs";

const SOURCE = "docs/diagrams/src/signals.mjs";
const mockup = (el) => ({
  ...el,
  customData: { excalidrawGenerators: { source: SOURCE, generator: GENERATOR } },
});

const TITLE_FONT = FONT_FAMILY.helvetica; // "normal"
const CODE_FONT = FONT_FAMILY.cascadia; // monospace
const INK = PALETTE.neutral.stroke;

const MARGIN = 60;
const NODE_W = 250;
const NODE_H = 180;
const NODE_GAP = 30;
const ROW_Y = 390;
const APP_W = 480;
const APP_H = 120;
const APP_Y = 60;
const BUS_DROP = 70; // trunk length below the emitter box
const BUS_Y = APP_Y + APP_H + BUS_DROP;

const audiences = [
  {
    id: "a_human",
    title: "Human visitors",
    code: ["/ (HTML) · h-card", "QR share · Link header"],
  },
  {
    id: "a_unfurl",
    title: "Link unfurlers",
    code: ["OG + Twitter meta", "og:image · profile meta"],
  },
  {
    id: "a_crawl",
    title: "Search crawlers",
    code: ["/robots.txt · /sitemap.xml", "JSON-LD Person · meta"],
  },
  {
    id: "a_llms",
    title: "LLMs / AI agents",
    code: ["/llms.txt · /contact.json", "JSON-LD · Link header"],
  },
  {
    id: "a_contacts",
    title: "Contact apps",
    code: ["/contact.vcf · vCard 4.0", "/.well-known/webfinger"],
  },
  {
    id: "a_mail",
    title: "Mail / PGP clients",
    code: ["/pgp.asc · WKD lookup", "/.well-known/openpgpkey/"],
  },
];

const rowW = audiences.length * NODE_W + (audiences.length - 1) * NODE_GAP;
const rowLeft = MARGIN;
const rowCentre = rowLeft + rowW / 2;

const elements = [];

// The emitting app, top centre.
const app = {
  id: "app",
  x: rowCentre - APP_W / 2,
  y: APP_Y,
  width: APP_W,
  height: APP_H,
};

const appTitleText = "Profile page";
const appTitleId = newId();
const appTitle = mockup(
  textElement({
    id: appTitleId,
    text: appTitleText,
    x: Math.round(app.x + app.width / 2 - measureText(appTitleText, 22).width / 2),
    y: app.y + 30,
    fontSize: 22,
    fontFamily: TITLE_FONT,
    containerId: app.id,
    strokeColor: PALETTE.blue.stroke,
  }),
);
const appNoteText = "one SQLite DB · one admin editor";
const appNote = mockup(
  textElement({
    text: appNoteText,
    x: Math.round(app.x + app.width / 2 - measureText(appNoteText, 14).width / 2),
    y: app.y + 76,
    fontSize: 14,
    fontFamily: CODE_FONT,
    strokeColor: PALETTE.blue.stroke,
  }),
);
elements.push(
  mockup(
    baseElement({
      id: app.id,
      type: "rectangle",
      x: app.x,
      y: app.y,
      width: app.width,
      height: app.height,
      strokeColor: PALETTE.blue.stroke,
      backgroundColor: PALETTE.blue.fill,
      roundness: { type: 3 },
      boundElements: [{ type: "text", id: appTitleId }],
    }),
  ),
);
elements.push(appTitle);
elements.push(appNote);

// Destination nodes in a horizontal row.
for (let i = 0; i < audiences.length; i++) {
  const a = audiences[i];
  const x = rowLeft + i * (NODE_W + NODE_GAP);
  const y = ROW_Y;
  const cx = x + NODE_W / 2;
  const tone = PALETTE.green;

  const node = { id: a.id, x, y, width: NODE_W, height: NODE_H };

  const titleId = newId();
  const title = mockup(
    textElement({
      id: titleId,
      text: a.title,
      x: Math.round(cx - measureText(a.title, 20).width / 2),
      y: y + 44,
      fontSize: 20,
      fontFamily: TITLE_FONT,
      containerId: node.id,
      strokeColor: tone.stroke,
    }),
  );

  elements.push(
    mockup(
      baseElement({
        id: node.id,
        type: "rectangle",
        x,
        y,
        width: NODE_W,
        height: NODE_H,
        strokeColor: tone.stroke,
        backgroundColor: tone.fill,
        roundness: { type: 3 },
        boundElements: [{ type: "text", id: titleId }],
      }),
    ),
  );
  elements.push(title);

  // Code-font details, free text centred inside the node.
  let lineY = y + 92;
  for (const line of a.code) {
    elements.push(
      mockup(
        textElement({
          text: line,
          x: Math.round(cx - measureText(line, 14).width / 2),
          y: lineY,
          fontSize: 14,
          fontFamily: CODE_FONT,
          strokeColor: INK,
          textAlign: "left",
          verticalAlign: "top",
        }),
      ),
    );
    lineY += 22;
  }
}

// Elbowed connectors: trunk from the emitter, a shared horizontal bus, then a
// vertical drop into each node's top edge.
const appNode = { id: app.id, x: app.x, y: app.y, width: app.width, height: app.height };
const trunkX = app.x + app.width / 2;
const trunkTop = app.y + app.height;

for (let i = 0; i < audiences.length; i++) {
  const a = audiences[i];
  const node = {
    id: a.id,
    x: rowLeft + i * (NODE_W + NODE_GAP),
    y: ROW_Y,
    width: NODE_W,
    height: NODE_H,
  };
  const targetX = node.x + node.width / 2;
  const dx = Math.round(targetX - trunkX);
  const dropY = ROW_Y - trunkTop;
  const busDy = BUS_Y - trunkTop;
  const id = newId();
  elements.push(
    mockup(
      baseElement({
        id,
        type: "arrow",
        x: Math.round(trunkX),
        y: Math.round(trunkTop),
        width: Math.abs(dx),
        height: dropY,
        strokeColor: PALETTE.blue.stroke,
        strokeWidth: 2,
        roundness: { type: 2 },
        points: [
          [0, 0],
          [0, busDy],
          [dx, busDy],
          [dx, dropY],
        ],
        lastCommittedPoint: null,
        startBinding: {
          elementId: appNode.id,
          focus: 0,
          gap: 4,
          fixedPoint: [0.5, 1],
        },
        endBinding: {
          elementId: node.id,
          focus: 0,
          gap: 4,
          fixedPoint: [0.5, 0],
        },
        startArrowhead: null,
        endArrowhead: "arrow",
        elbowed: true,
      }),
    ),
  );
  const appEl = elements.find((e) => e.id === appNode.id);
  appEl.boundElements = [...appEl.boundElements, { type: "arrow", id }];
  const nodeEl = elements.find((e) => e.id === node.id);
  nodeEl.boundElements = [...nodeEl.boundElements, { type: "arrow", id }];
}

const scene = {
  type: "excalidraw",
  version: FILE_VERSION,
  source: "https://excalidraw.com",
  elements,
  appState: { viewBackgroundColor: "#ffffff", gridSize: null },
  files: {},
};

process.stdout.write(JSON.stringify(scene, null, 2) + "\n");
