/** Pixel coordinates are physical (left to right in every language). Crops use exclusive right/bottom edges. */
export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export interface Box extends Size { x: number; y: number }
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export const whole = ({ width, height }: Size): Box => ({ x: 0, y: 0, width, height });
export const centre = ({ x, y, width, height }: Box): Point => ({
  x: x + Math.floor(width / 2), y: y + Math.floor(height / 2),
});

export function clipPoint(point: Point, crop: Box): Point {
  return {
    x: clamp(Math.floor(point.x), crop.x, crop.x + crop.width - 1),
    y: clamp(Math.floor(point.y), crop.y, crop.y + crop.height - 1),
  };
}

export function selection(a: Point, b: Point, image: Size): Box {
  const start = clipPoint(a, whole(image));
  const end = clipPoint(b, whole(image));
  return {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x) + 1, height: Math.abs(start.y - end.y) + 1,
  };
}

/** A 9×9 neighbourhood, clipped before reading, never sampling outside the crop. */
export function neighbourhood(at: Point, crop: Box): Box {
  const a = clipPoint({ x: at.x - 4, y: at.y - 4 }, crop);
  const b = clipPoint({ x: at.x + 4, y: at.y + 4 }, crop);
  return { ...a, width: b.x - a.x + 1, height: b.y - a.y + 1 };
}

/** Parent camera, touch and keyboard paths all work in the already EXIF-oriented bitmap. */
export function rotateBox(box: Box, image: Size): Box {
  return { x: image.height - box.y - box.height, y: box.x, width: box.height, height: box.width };
}

/** Only pixels fully inside the visible area may be included by "Crop to view". */
export function visibleSelection(view: Box): Box | null {
  const x = Math.ceil(view.x), y = Math.ceil(view.y);
  const width = Math.floor(view.x + view.width) - x, height = Math.floor(view.y + view.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** Reframe a selected object in its own aspect ratio (a tall screenshot may
 * contain a wide product). This only changes the viewport, never the crop. */
export function fittedSize(image: Size, crop: Box): Size {
  const pad = Math.ceil(Math.max(crop.width, crop.height) * 0.06);
  return { width: Math.min(image.width, crop.width + 2 * pad), height: Math.min(image.height, crop.height + 2 * pad) };
}

export function moveCrop(crop: Box, dx: number, dy: number, image: Size): Box {
  return {
    ...crop,
    x: clamp(crop.x + dx, 0, image.width - crop.width),
    y: clamp(crop.y + dy, 0, image.height - crop.height),
  };
}

export function viewport(image: Size, focus: Point, zoom: number, frame: Size = image): Box {
  const width = frame.width / zoom;
  const height = frame.height / zoom;
  return {
    x: clamp(focus.x - width / 2, 0, image.width - width),
    y: clamp(focus.y - height / 2, 0, image.height - height),
    width, height,
  };
}

/** Read the CSS bounds on each event so zoom, transformed overlays and DPI never offset the tap. */
export function pixelAt(client: Point, bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, view: Box): Point {
  return {
    x: Math.floor(view.x + (client.x - bounds.left) * view.width / bounds.width),
    y: Math.floor(view.y + (client.y - bounds.top) * view.height / bounds.height),
  };
}
