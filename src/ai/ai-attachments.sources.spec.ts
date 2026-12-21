jest.mock('@nestjs/schedule', () => ({ Cron: () => () => undefined }));
jest.mock('unpdf', () => ({ extractText: jest.fn(), getDocumentProxy: jest.fn() }));
jest.mock('mammoth', () => ({ __esModule: true, default: { extractRawText: jest.fn() } }));

import { AiAttachmentsService } from './ai-attachments.service';

describe('course sources', () => {
  it('lists a course source with its size and never its text', async () => {
    const prisma = { aiAttachment: { findMany: async () => [{ id: 'a', filename: 'policy.txt', text: 'secret policy text', createdAt: new Date('2026-01-02T03:04:05Z') }] } };
    const list = await new AiAttachmentsService(prisma as never).listFor('org1', 'c1');
    expect(list).toEqual([{ id: 'a', filename: 'policy.txt', characters: 18, addedAt: '2026-01-02T03:04:05.000Z' }]);
    expect(JSON.stringify(list)).not.toContain('secret');
  });

  it('refuses to remove a source of another course or company', async () => {
    const calls: unknown[] = [];
    const prisma = { aiAttachment: { deleteMany: async (a: unknown) => (calls.push(a), { count: 0 }) } };
    await expect(new AiAttachmentsService(prisma as never).removeFrom('org1', 'c1', 'x')).rejects.toMatchObject({ status: 404 });
    expect(calls[0]).toEqual({ where: { id: 'x', orgId: 'org1', courseId: 'c1' } });
  });
});
