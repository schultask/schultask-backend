import { readFileSync } from 'fs';
import { join } from 'path';

// A table that points at a company and does not cascade must be cleared by the company purge,
// or deleting a company fails on that table's foreign key.
describe('company purge', () => {
  it('clears every table that points at a company without a cascade', () => {
    const schema = readFileSync(join(__dirname, '../../prisma/schema.prisma'), 'utf8');
    const purge = readFileSync(join(__dirname, 'company-data.service.ts'), 'utf8');
    const missing: string[] = [];
    for (const [, name, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
      if (name === 'Organization') continue;
      const relation = body.match(/@relation\(fields: \[orgId\], references: \[id\]([^)]*)\)/);
      if (!relation || relation[1].includes('onDelete: Cascade')) continue;
      const model = name[0].toLowerCase() + name.slice(1);
      if (!purge.includes(`prisma.${model}.`) && !purge.includes(`'${model}'`)) missing.push(name);
    }
    expect(missing).toEqual([]);
  });
});
