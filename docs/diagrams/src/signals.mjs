#!/usr/bin/env node
// Signals emitted by the profile page — one source (top) to its audiences
// (horizontal row below). Custom geometry: the spec builder's automatic
// layered layout cannot do a 6-wide fan or mixed title/code fonts, so this
// generator places nodes and text explicitly using the vendored low-level
// helpers.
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
  boundaryPoint,
  centre,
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
const NODE_H = 190;
const NODE_GAP = 30;
const ROW_Y = 660;
const APP_W = 600;
const APP_H = 110;
const APP_Y = 130;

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

// Loose heading, top-left.
elements.push(
  mockup(
    textElement({
      text: "Signals emitted by nielsemmer.com",
      x: MARGIN,
      y: 44,
      fontSize: 26,
      fontFamily: TITLE_FONT,
      strokeColor: INK,
    }),
  ),
);

// The emitting app, top centre.
const app = {
  id: "app",
  x: rowCentre - APP_W / 2,
  y: APP_Y,
  width: APP_W,
  height: APP_H,
};

function centredText(text, fontFamily, fontSize, cx, topY, colour) {
  const w = measureText(text, fontSize).width;
  return textElement({
    text,
    x: Math.round(cx - w / 2),
    y: Math.round(topY),
    fontSize,
    fontFamily,
    strokeColor: colour,
    textAlign: "left",
    verticalAlign: "top",
  });
}

// App title is bound to its shape (normal font); the SQLite note below it is
// free text in code font.
const appTitleId = newId();
const appTitleText = "nielsemmer.com profile page";
const appTitle = mockup(
  textElement({
    id: appTitleId,
    text: appTitleText,
    x: Math.round(app.x + app.width / 2 - measureText(appTitleText, 22).width / 2),
    y: app.y + 24,
    fontSize: 22,
    fontFamily: TITLE_FONT,
    containerId: app.id,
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
elements.push(
  mockup(
    centredText(
      "one SQLite DB · one admin editor",
      CODE_FONT,
      14,
      app.x + app.width / 2,
      app.y + 66,
      PALETTE.blue.stroke,
    ),
  ),
);

// Destination nodes in a horizontal row.
for (let i = 0; i < audiences.length; i++) {
  const a = audiences[i];
  const x = rowLeft + i * (NODE_W + NODE_GAP);
  const y = ROW_Y;
  const cx = x + NODE_W / 2;
  const tone = PALETTE.green;

  const node = {
    id: a.id,
    x,
    y,
    width: NODE_W,
    height: NODE_H,
  };

  const titleId = newId();
  const title = mockup(
    textElement({
      id: titleId,
      text: a.title,
      x: 0,
      y: 0,
      fontSize: 20,
      fontFamily: TITLE_FONT,
      containerId: node.id,
      strokeColor: tone.stroke,
    }),
  );
  const titleSize = measureText(a.title, 20);
  title.x = Math.round(cx - titleSize.width / 2);
  title.y = Math.round(y + 28);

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
        boundElements: [
          { type: "text", id: titleId },
          // arrows appended below
        ],
      }),
    ),
  );
  elements.push(title);

  // Code-font details, free text centred inside the node.
  let lineY = y + 82;
  for (const line of a.code) {
    const t = mockup(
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
    );
    elements.push(t);
    lineY += 22;
  }
}

// Arrows from the app to each destination.
const appNode = {
  id: app.id,
  x: app.x,
  y: app.y,
  width: app.width,
  height: app.height,
};
for (let i = 0; i < audiences.length; i++) {
  const a = audiences[i];
  const node = {
    id: a.id,
    x: rowLeft + i * (NODE_W + NODE_GAP),
    y: ROW_Y,
    width: NODE_W,
    height: NODE_H,
  };
  const p1 = boundaryPoint(appNode, centre(node));
  const p2 = boundaryPoint(node, centre(appNode));
  const dx = Math.round(p2.x - p1.x);
  const dy = Math.round(p2.y - p1.y);
  const id = newId();
  elements.push(
    mockup(
      baseElement({
        id,
        type: "arrow",
        x: Math.round(p1.x),
        y: Math.round(p1.y),
        width: Math.abs(dx),
        height: Math.abs(dy),
        strokeColor: PALETTE.blue.stroke,
        strokeWidth: 2,
        roundness: { type: 2 },
        points: [
          [0, 0],
          [dx, dy],
        ],
        lastCommittedPoint: null,
        startBinding: { elementId: appNode.id, focus: 0, gap: 5 },
        endBinding: { elementId: node.id, focus: 0, gap: 5 },
        startArrowhead: null,
        endArrowhead: "arrow",
        elbowed: false,
      }),
    ),
  );
  // Record the binding on both endpoints.
  const appEl = elements.find((e) => e.id === appNode.id);
  appEl.boundElements = [
    ...(appEl.boundElements ?? []),
    { type: "arrow", id },
  ];
  const nodeEl = elements.find((e) => e.id === node.id);
  nodeEl.boundElements = [
    ...(nodeEl.boundElements ?? []),
    { type: "arrow", id },
  ];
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
