// lodge's address is an origin with any port and no path: https, or http only
// on 127.0.0.1 or localhost for lodge's development build. A match pattern
// has no port, so the requested host permission covers every port of the
// host, while the stored origin keeps the port that requests use.
export function lodgeOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`not an address: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`lodge's address is https, or http on 127.0.0.1 or localhost: ${raw}`);
  }
  if (url.protocol === "http:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`lodge's address is https, or http on 127.0.0.1 or localhost: ${raw}`);
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error(`an address is an origin, without a path or credentials: ${raw}`);
  }
  return url.origin;
}

export function hostPattern(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

export function sameHost(first: string, second: string): boolean {
  const a = new URL(first);
  const b = new URL(second);
  return a.protocol === b.protocol && a.hostname === b.hostname;
}
