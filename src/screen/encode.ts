// A canvas as a picture file, encoded at once. The page does not use a canvas's own toBlob and
// convertToBlob: Chromium holds them until the page is idle, for a second or more while it draws.

/** What the canvas shows, as the bytes of a picture file. */
export function pictureBytes(
  canvas: HTMLCanvasElement,
  mime: 'image/jpeg' | 'image/png',
  quality?: number,
): Uint8Array {
  const url = canvas.toDataURL(mime, quality);
  if (url === 'data:,') throw new Error('The browser could not encode the picture.');
  const binary = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
