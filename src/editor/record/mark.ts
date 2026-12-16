// den-kit's mark on a video: its eight squares and its name, small, in the lower right corner. It looks the
// same in every theme, because a video does not follow the theme den-kit is shown in.

/** The squares of den-kit's logo, in the colours of the module types of the Tile Light theme. */
const SQUARES = [
  '#fa551e',
  '#0061fe',
  '#b4dc19',
  '#c8aff0',
  '#3dd3ee',
  '#283750',
  '#7a2348',
  '#fad24b',
];
const NAME = 'den-kit';

/** How far the mark is from the corner, at a scale of 1. */
export const MARK_MARGIN = 12;

/**
 * The scale the mark is drawn at on a video `width` pixels wide: its name is about an eightieth of the
 * width high, and never too small to read.
 */
export const markScale = (width: number): number => Math.max(12, width * 0.012) / 13;

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** The mark's own size at a scale: at 1 its name is 13 pixels high. */
export function markSize(ctx: Context, scale: number): { width: number; height: number } {
  ctx.font = font(scale);
  return {
    width: Math.ceil((8 + 22 + 7 + 9) * scale + ctx.measureText(NAME).width),
    height: Math.ceil(26 * scale),
  };
}

const font = (scale: number) => `700 ${13 * scale}px "Schibsted Grotesk", system-ui, sans-serif`;

/** Settles when the mark's font can be drawn; the theme den-kit is shown in may not have loaded it. */
export const markReady = (): Promise<void> =>
  document.fonts.load(font(1), NAME).then(
    () => {},
    () => {},
  );

/** Draws the mark with its upper left corner at (x, y). */
export function drawMark(ctx: Context, x: number, y: number, scale: number) {
  const { width, height } = markSize(ctx, scale);
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgb(30 25 25 / 0.5)';
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height, 6 * scale);
  ctx.fill();
  SQUARES.forEach((colour, i) => {
    ctx.fillStyle = colour;
    ctx.fillRect(
      (8 + (i % 4) * 6) * scale,
      (8 + Math.floor(i / 4) * 6) * scale,
      4 * scale,
      4 * scale,
    );
  });
  ctx.fillStyle = '#ffffff';
  ctx.font = font(scale);
  ctx.textBaseline = 'middle';
  ctx.fillText(NAME, (8 + 22 + 7) * scale, height / 2 + scale);
  ctx.restore();
}

/** Draws the mark in the lower right corner of a video frame of `width` × `height` pixels. */
export function markCorner(ctx: Context, width: number, height: number) {
  const scale = markScale(width);
  const size = markSize(ctx, scale);
  const margin = MARK_MARGIN * scale;
  drawMark(ctx, width - size.width - margin, height - size.height - margin, scale);
}
