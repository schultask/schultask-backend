// Hosts an embed block may show. Anything else is refused when the block is saved, and the player
// checks again before it draws the frame. Adding a host here is a security decision: the page inside
// the frame runs its own scripts.
export const EMBED_HOSTS = ['www.youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com'];

export function isAllowedEmbedUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && EMBED_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}
