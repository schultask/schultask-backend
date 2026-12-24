import { readFileSync } from 'fs';
import { join } from 'path';

// A table that points at a user and neither cascades nor empties the column blocks the nightly purge,
// so that purge has to deal with it itself.
describe('user purge', () => {
  it('handles every table that points at a user without cascade or set null', () => {
    const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const purge = readFileSync(join(__dirname, 'me.service.ts'), 'utf8');
    const missing: string[] = [];
    for (const [, name, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      const table = body.match(/@@map\("(\w+)"\)/)?.[1];
      const model = name[0].toLowerCase() + name.slice(1);
      for (const [, optional, options] of body.matchAll(/^\s+\w+\s+User(\?)?\s+@relation\((.*)\)/gm)) {
        if (!options.includes('fields:') || /onDelete: (Cascade|SetNull)/.test(options)) continue;
        if (optional && !options.includes('onDelete:')) continue;
        if (!new RegExp(`prisma\\.${model}\\.(updateMany|deleteMany)|UPDATE ${table} `).test(purge)) missing.push(name);
      }
    }
    expect(missing).toEqual([]);
  });
});
