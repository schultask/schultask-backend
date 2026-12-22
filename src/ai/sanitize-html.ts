const ALLOWED = new Set(['p', 'h3', 'h4', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'blockquote', 'br']);

// AI output (and any source text it was shown) ends up in a lesson learners
// read, so only plain formatting tags survive and none keeps attributes.
export function sanitizeLessonHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi, (_tag, slash: string, name: string) => {
      const tag = name.toLowerCase();
      if (!ALLOWED.has(tag)) return '';
      return tag === 'br' ? '<br>' : `<${slash}${tag}>`;
    })
    .trim();
}
