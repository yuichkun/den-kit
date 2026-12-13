// Only an editor with its own isolated work site can open code parts.
export function workOrigin(page: string, development = false) {
  if (development && /^http:\/\/127\.0\.0\.1:\d+$/.test(page))
    return (label: string) => `http://${label}.localhost:${new URL(page).port}`;
  if (page === 'https://den-kit.app') return (label: string) => `https://${label}.den-kit.com`;
  return null;
}
