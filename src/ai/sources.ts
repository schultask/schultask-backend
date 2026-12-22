export type SourceFile = { filename: string; text: string };

// The documents a course was written from, in the two shapes the AI needs: all the text, and each file by name so a quote can be checked.
export function toSources(files: SourceFile[]): { sourceText: string; sourceDocs: { name: string; text: string }[] } {
  return { sourceText: files.map((f) => f.text).join('\n\n'), sourceDocs: files.map((f) => ({ name: f.filename, text: f.text })) };
}
