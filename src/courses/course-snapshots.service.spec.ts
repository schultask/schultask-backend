import { CourseSnapshotsService, KEPT_SNAPSHOTS } from './course-snapshots.service';

const text = (body: string) => ({ id: 'b', type: 'text', contentUrl: null, contentKey: null, contentJson: { body }, sortOrder: 0 });
const lesson = (id: string, body: string) => ({ id, title: id, sortOrder: 0, durationMinutes: 5, required: true, tags: [], aiWritten: true, reviewedAt: null, aiNotes: null, blocks: [text(body)] });

function build(modules: unknown[], existing: { id: string }[] = []) {
  const created: unknown[] = [];
  const deleted: string[][] = [];
  const prisma = {
    course: { findUnique: async () => ({ title: 'T', modules }) },
    courseSnapshot: {
      create: async (a: unknown) => created.push(a),
      findMany: async () => existing,
      deleteMany: async (a: { where: { id: { in: string[] } } }) => deleted.push(a.where.id.in),
    },
  };
  return { service: new CourseSnapshotsService(prisma as never, {} as never), created, deleted };
}

describe('course snapshots', () => {
  it('saves the whole course with its counts before the AI writes it again', async () => {
    const { service, created } = build([{ id: 'm1', title: 'M', sortOrder: 0, lessons: [lesson('l1', '<p>Real text</p>'), lesson('l2', '<p>More</p>')] }]);
    await service.snapshot('c1', 'ai_regenerate');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ data: { courseId: 'c1', reason: 'ai_regenerate', moduleCount: 1, lessonCount: 2 } });
  });

  it('saves nothing for a course whose lessons are still empty', async () => {
    const { service, created } = build([{ id: 'm1', title: 'M', sortOrder: 0, lessons: [lesson('l1', '')] }]);
    await service.snapshot('c1', 'ai_regenerate');
    expect(created).toHaveLength(0);
  });

  it('drops the oldest snapshots beyond the newest few', async () => {
    const { service, deleted } = build([{ id: 'm1', title: 'M', sortOrder: 0, lessons: [lesson('l1', '<p>x y</p>')] }], [{ id: 'old1' }, { id: 'old2' }]);
    await service.snapshot('c1', 'ai_regenerate');
    expect(KEPT_SNAPSHOTS).toBe(3);
    expect(deleted).toEqual([['old1', 'old2']]);
  });
});
