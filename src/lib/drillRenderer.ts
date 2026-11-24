import type jsPDF from 'jspdf';
import { DrillSpec } from './drillDiagram';
import { CONE_COLORS, COACH_FILL, DRILL_PALETTE, PLAYER_COLORS } from './drillDrawing';

type RGB = [number, number, number];

export const DRILL_COLORS: Record<string, RGB> = {
  teamA:   [59, 130, 246],
  teamB:   [236, 72, 153],
  neutral: [250, 204, 21],
  wall:    [34, 197, 94],
  keeper:  [148, 163, 184],
  pitch:   [37, 99, 235],
  ink:     [15, 23, 42],
  muted:   [148, 163, 184],
  ball:    [226, 232, 240],
};

export interface Box { x: number; y: number; w: number; h: number }

const MARKER = 2.2;      // triangle half-width, mm
const GOAL_W = 9;        // goal mouth, mm
const GOAL_D = 2.2;      // goal depth, mm

function marker(doc: jsPDF, cx: number, cy: number, color: RGB) {
  doc.setFillColor(color[0], color[1], color[2]);
  doc.setDrawColor(255, 255, 255);
  doc.setLineWidth(0.2);
  doc.triangle(cx, cy - MARKER, cx - MARKER, cy + MARKER * 0.85, cx + MARKER, cy + MARKER * 0.85, 'FD');
}

function goal(doc: jsPDF, cx: number, edgeY: number, facing: 'up' | 'down') {
  const c = DRILL_COLORS.pitch;
  doc.setDrawColor(c[0], c[1], c[2]);
  doc.setFillColor(255, 255, 255);
  doc.setLineWidth(0.5);
  const top = facing === 'up' ? edgeY - GOAL_D : edgeY;
  doc.rect(cx - GOAL_W / 2, top, GOAL_W, GOAL_D, 'FD');
}

function ballStack(doc: jsPDF, cx: number, cy: number, count = 4) {
  const r = 0.75;
  const gap = 2.1;
  const w = count * gap + 1.6;
  const c = DRILL_COLORS.pitch;
  doc.setDrawColor(c[0], c[1], c[2]);
  doc.setFillColor(255, 255, 255);
  doc.setLineWidth(0.3);
  doc.rect(cx - w / 2, cy - 1.7, w, 3.4, 'FD');
  doc.setFillColor(DRILL_COLORS.ball[0], DRILL_COLORS.ball[1], DRILL_COLORS.ball[2]);
  doc.setDrawColor(120, 130, 145);
  doc.setLineWidth(0.15);
  for (let i = 0; i < count; i++) {
    doc.circle(cx - w / 2 + 1.6 + i * gap, cy, r, 'FD');
  }
}

function gridPositions(area: Box, n: number): { x: number; y: number }[] {
  if (n <= 0) return [];
  const cols = Math.min(3, Math.max(1, Math.round(Math.sqrt(n))));
  const rows = Math.ceil(n / cols);
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const inRow = Math.min(cols, n - r * cols);
    out.push({
      x: area.x + (area.w * (c + 0.5)) / inRow,
      y: area.y + (area.h * (r + 0.5)) / rows,
    });
  }
  return out;
}

function spread(from: number, to: number, n: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [(from + to) / 2];
  const step = (to - from) / (n + 1);
  return Array.from({ length: n }, (_, i) => from + step * (i + 1));
}

export function drawDrillDiagram(doc: jsPDF, spec: DrillSpec, box: Box): void {
  const padTop = 4.5;
  const padRight = 8;
  const padOther = 5;
  const availW = box.w - padOther - padRight;
  const availH = box.h - padTop - padOther;
  if (availW <= 10 || availH <= 10) return;

  const ratio = spec.length / Math.max(1, spec.width);
  let pw = availW;
  let ph = pw / ratio;
  if (ph > availH) { ph = availH; pw = ph * ratio; }
  // Very long, thin areas would otherwise collapse to an unreadable sliver.
  ph = Math.max(ph, Math.min(availH, 22));

  const px = box.x + padOther + (availW - pw) / 2;
  const py = box.y + padTop + (availH - ph) / 2;
  const pc = DRILL_COLORS.pitch;
  doc.setDrawColor(pc[0], pc[1], pc[2]);
  doc.setFillColor(255, 255, 255);
  doc.setLineWidth(0.6);
  doc.rect(px, py, pw, ph, 'FD');

  const unit = spec.unit === 'steps' ? ' Schritte' : ' m';
  doc.setFontSize(6.5);
  doc.setTextColor(DRILL_COLORS.muted[0], DRILL_COLORS.muted[1], DRILL_COLORS.muted[2]);
  doc.text(`${spec.length}${unit}`, px + 1.5, py - 1.2);
  doc.text(`${spec.width}${unit}`, px + pw + 2.4, py + ph / 2, { angle: 270 });

  const keeperSpots: { x: number; y: number }[] = [];
  if (spec.goals === 'two') {
    goal(doc, px + pw / 2, py, 'up');
    goal(doc, px + pw / 2, py + ph, 'down');
    keeperSpots.push({ x: px + pw / 2, y: py + 3.2 }, { x: px + pw / 2, y: py + ph - 3.2 });
  } else if (spec.goals === 'one') {
    goal(doc, px + pw / 2, py, 'up');
    keeperSpots.push({ x: px + pw / 2, y: py + 3.2 });
  } else if (spec.goals === 'fourMini') {
    [0.28, 0.72].forEach(f => {
      goal(doc, px + pw * f, py, 'up');
      goal(doc, px + pw * f, py + ph, 'down');
    });
  }

  const inset = 5.5;
  const inner: Box = {
    x: px + inset,
    y: py + inset,
    w: Math.max(4, pw - inset * 2),
    h: Math.max(4, ph - inset * 2),
  };

  if (spec.kind === 'lineDrill' || spec.kind === 'finishing') {
    // A queue lines up on the bottom edge, working towards the goal.
    const xs = spread(px, px + pw, Math.max(1, spec.teamA));
    xs.forEach(x => marker(doc, x, py + ph - inset * 0.8, DRILL_COLORS.teamA));
    if (spec.teamB > 0) {
      spread(px, px + pw, spec.teamB).forEach(x => marker(doc, x, py + ph / 2, DRILL_COLORS.teamB));
    }
  } else {
    // Adjacent pairs, the way a printed plan shows who marks whom.
    const pairs = Math.max(spec.teamA, spec.teamB);
    const spots = gridPositions(inner, pairs);
    const offset = spec.teamA > 0 && spec.teamB > 0 ? 1.7 : 0;
    spots.forEach((p, i) => {
      if (i < spec.teamA) marker(doc, p.x - offset, p.y, DRILL_COLORS.teamA);
      if (i < spec.teamB) marker(doc, p.x + offset, p.y, DRILL_COLORS.teamB);
    });
  }

  if (spec.neutrals > 0) {
    const onTop = Math.ceil(spec.neutrals / 2);
    const onSides = spec.neutrals - onTop;
    spread(px, px + pw, onTop).forEach(x => marker(doc, x, py - 3, DRILL_COLORS.neutral));
    if (onSides >= 1) marker(doc, px - 3, py + ph / 2, DRILL_COLORS.neutral);
    if (onSides >= 2) marker(doc, px + pw + 3, py + ph / 2, DRILL_COLORS.neutral);
    if (onSides > 2) {
      spread(px, px + pw, onSides - 2).forEach(x => marker(doc, x, py + ph + 3, DRILL_COLORS.neutral));
    }
  }

  if (spec.wallPlayers > 0) {
    const top = Math.ceil(spec.wallPlayers / 2);
    spread(px, px + pw, top).forEach(x => marker(doc, x, py - 3, DRILL_COLORS.wall));
    spread(px, px + pw, spec.wallPlayers - top).forEach(x => marker(doc, x, py + ph + 3, DRILL_COLORS.wall));
  }

  keeperSpots.slice(0, spec.keepers).forEach(p => marker(doc, p.x, p.y, DRILL_COLORS.keeper));

  if (spec.ballStacks >= 1) ballStack(doc, px + pw / 2, py + ph + (spec.wallPlayers ? 7.5 : 4));
  if (spec.ballStacks >= 2) ballStack(doc, px + pw / 2, py - (spec.neutrals || spec.wallPlayers ? 7.5 : 4));
}

export interface DiagramLegendLabels {
  title: string; players: string; material: string;
  run: string; dribble: string; pass: string; shot: string;
}

// Height drawDiagramLegend uses, so callers can reserve the space.
export const DIAGRAM_LEGEND_HEIGHT = 40;

type PathKind = 'run' | 'dribble' | 'pass' | 'shot';

const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const LEGEND_HEAD: RGB = [74, 144, 226];
const LEGEND_CAPTION: RGB = [31, 78, 121];

function legendArrow(doc: jsPDF, x: number, y: number, kind: PathKind) {
  const ink = DRILL_COLORS.ink;
  doc.setDrawColor(ink[0], ink[1], ink[2]);
  doc.setFillColor(ink[0], ink[1], ink[2]);
  doc.setLineWidth(kind === 'shot' ? 0.6 : 0.4);
  if (kind === 'run') doc.setLineDashPattern([1.2, 0.8], 0);
  else if (kind === 'dribble') doc.setLineDashPattern([0.3, 0.7], 0);
  else doc.setLineDashPattern([], 0);
  doc.line(x, y, x + 6.5, y);
  doc.setLineDashPattern([], 0);
  doc.triangle(x + 6.2, y - 1, x + 8, y, x + 6.2, y + 1, 'F');
  if (kind === 'shot') doc.circle(x + 0.4, y, 0.6, 'F');
}

function inkStroke(doc: jsPDF, width: number) {
  const ink = DRILL_COLORS.ink;
  doc.setDrawColor(ink[0], ink[1], ink[2]);
  doc.setLineWidth(width);
}

function fillHex(doc: jsPDF, color: string) {
  const [r, g, b] = hex(color);
  doc.setFillColor(r, g, b);
}

// The symbol set the coaches use on paper: triangles are players, dots are cones.
export function drawDiagramLegend(doc: jsPDF, x: number, y: number, w: number, labels: DiagramLegendLabels): number {
  const slot = (n: number, i: number) => x + (w * (i + 0.5)) / n;
  const caption = (text: string, cy: number) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(LEGEND_CAPTION[0], LEGEND_CAPTION[1], LEGEND_CAPTION[2]);
    doc.text(text, x + w / 2, cy, { align: 'center' });
    doc.setFont('helvetica', 'normal');
  };

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.rect(x, y, w, DIAGRAM_LEGEND_HEIGHT, 'S');
  doc.setFillColor(LEGEND_HEAD[0], LEGEND_HEAD[1], LEGEND_HEAD[2]);
  doc.rect(x, y, w, 5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(7.5);
  doc.text(labels.title, x + w / 2, y + 3.6, { align: 'center' });

  const py = y + 8.6;
  PLAYER_COLORS.forEach((c, i) => {
    fillHex(doc, DRILL_PALETTE[c]);
    inkStroke(doc, 0.2);
    const cx = slot(PLAYER_COLORS.length, i);
    doc.triangle(cx, py - 1.9, cx - 2, py + 1.6, cx + 2, py + 1.6, 'FD');
  });
  caption(labels.players, py + 5);

  // Material, first row: coach, ball, dummy, pole, then the cones.
  const my = py + 9.4;
  const n = 4 + CONE_COLORS.length;
  fillHex(doc, COACH_FILL);
  inkStroke(doc, 0.2);
  doc.circle(slot(n, 0), my, 1.7, 'FD');
  doc.setFontSize(5.5);
  doc.setTextColor(DRILL_COLORS.ink[0], DRILL_COLORS.ink[1], DRILL_COLORS.ink[2]);
  doc.text('C', slot(n, 0), my + 0.7, { align: 'center' });
  doc.setFillColor(255, 255, 255);
  inkStroke(doc, 0.45);
  doc.circle(slot(n, 1), my, 1, 'FD');
  const fx = slot(n, 2);
  fillHex(doc, DRILL_PALETTE.yellow);
  inkStroke(doc, 0.15);
  doc.circle(fx, my - 1.6, 0.6, 'FD');
  doc.rect(fx - 0.7, my - 0.9, 1.4, 1.6, 'FD');
  doc.line(fx - 0.4, my + 0.7, fx - 0.4, my + 2);
  doc.line(fx + 0.4, my + 0.7, fx + 0.4, my + 2);
  const blue = hex(DRILL_PALETTE.blue);
  doc.setFillColor(blue[0], blue[1], blue[2]);
  doc.rect(slot(n, 3) - 0.35, my - 2, 0.7, 4, 'F');
  CONE_COLORS.forEach((c, i) => {
    fillHex(doc, DRILL_PALETTE[c]);
    inkStroke(doc, 0.15);
    doc.circle(slot(n, 4 + i), my, 0.9, 'FD');
  });

  // Material, second row: field, goal, mini goal.
  const gy = my + 4.6;
  const base = gy + 2.8;
  doc.setDrawColor(blue[0], blue[1], blue[2]);
  doc.setLineWidth(0.4);
  doc.rect(slot(3, 0) - 2.2, gy - 1.6, 4.4, 4.4, 'S');
  const goalShape = (cx: number, half: number, depth: number) => {
    doc.line(cx - half, base, cx - half, base - depth);
    doc.line(cx - half, base - depth, cx + half, base - depth);
    doc.line(cx + half, base - depth, cx + half, base);
  };
  goalShape(slot(3, 1), 4, 3.6);
  goalShape(slot(3, 2), 1.8, 2.2);
  caption(labels.material, gy + 7.2);

  // Paths, two per row.
  const ay = gy + 11.6;
  const paths: PathKind[] = ['run', 'dribble', 'pass', 'shot'];
  paths.forEach((kind, i) => {
    const ax = x + 2 + (i % 2) * (w / 2);
    const ry = ay + Math.floor(i / 2) * 4.4;
    legendArrow(doc, ax, ry, kind);
    doc.setFontSize(6);
    doc.setTextColor(LEGEND_CAPTION[0], LEGEND_CAPTION[1], LEGEND_CAPTION[2]);
    doc.text(labels[kind], ax + 9.5, ry + 0.9);
  });
  return DIAGRAM_LEGEND_HEIGHT;
}
