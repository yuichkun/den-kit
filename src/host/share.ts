// Both hosts build the link themselves. In particular the app's main process
// accepts only an ID from the page when opening the system browser.
export function isShareId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9]{12}$/.test(id);
}

export function shareUrl(origin: string, id: unknown): string {
  if (!isShareId(id)) throw Error('Invalid share ID.');
  return `${origin}/s/${id}`;
}
