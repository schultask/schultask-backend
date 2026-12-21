import { ForbiddenException } from '@nestjs/common';
import { ImagesService } from './images.service';
import type { PixabayProvider } from './pixabay.provider';

const hit = { id: '7', source: 'pixabay' as const, previewUrl: '', width: 1, height: 1, author: 'Maker', pageUrl: 'https://pixabay.com/x', tags: 'shield, security', kind: 'vector' };

function setup(flag: boolean, key: boolean, json: Record<string, unknown> = {}) {
  const update = jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'b', ...data }));
  const prisma = { organization: { findUniqueOrThrow: jest.fn().mockResolvedValue({ imageSearchEnabled: flag }) }, lessonBlock: { findUnique: jest.fn().mockResolvedValue({ id: 'b', contentJson: json }), update } };
  const provider = { available: key, search: jest.fn().mockResolvedValue([hit]), download: jest.fn().mockResolvedValue({ buffer: Buffer.from('x'), mimetype: 'image/png', extension: 'png', hit }) };
  const courses = { setBlockContent: jest.fn().mockResolvedValue({ contentKey: 'k' }) };
  const service = new ImagesService(prisma as never, provider as unknown as PixabayProvider, courses as never);
  return { service, provider, courses, update };
}
const dto = { id: '7', moduleId: 'm', lessonId: 'l', blockId: 'b' };

describe('ImagesService', () => {
  it('is on only when the company switch and the server key are both set', async () => {
    expect((await setup(true, true).service.status('o')).enabled).toBe(true);
    expect((await setup(false, true).service.status('o')).enabled).toBe(false);
    expect((await setup(true, false).service.status('o')).enabled).toBe(false);
  });

  it('refuses a search and a pick while it is off, without calling the provider', async () => {
    const off = setup(false, true);
    await expect(off.service.search('o', 'x', 'all', false)).rejects.toThrow(ForbiddenException);
    await expect(off.service.pick({} as never, 'o', dto)).rejects.toThrow(ForbiddenException);
    expect(off.provider.search).not.toHaveBeenCalled();
    expect(off.provider.download).not.toHaveBeenCalled();
  });

  it('stores the picture as the block content and keeps the credit and an existing alt text', async () => {
    const on = setup(true, true, { alt: 'A shield', placeholder: { ratio: '16:9', brief: 'b' } });
    await on.service.pick({} as never, 'o', dto);
    expect(on.courses.setBlockContent).toHaveBeenCalledWith(expect.anything(), 'm', 'l', 'b', expect.objectContaining({ originalname: 'pixabay-7.png', mimetype: 'image/png' }));
    const saved = on.update.mock.calls[0][0].data.contentJson;
    expect(saved).toMatchObject({ alt: 'A shield', credit: { source: 'Pixabay', author: 'Maker', url: 'https://pixabay.com/x' } });
  });

  it('uses the picture tags as alt text when the block has none', async () => {
    const on = setup(true, true);
    await on.service.pick({} as never, 'o', dto);
    expect(on.update.mock.calls[0][0].data.contentJson.alt).toBe('shield, security');
  });
});
