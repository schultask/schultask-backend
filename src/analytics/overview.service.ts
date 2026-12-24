import { MIN_GROUP_ANONYMOUS } from '../company/named-results.service';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OverviewQueryDto } from './dto/overview-query.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const startOfToday = () => new Date(isoDay(new Date()));
const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10);

// Org-wide learning numbers, computed from the tables as they are now (no
// waiting for the nightly rollup). orgId always comes from the caller's JWT.
@Injectable()
export class OverviewService {
  constructor(private readonly prisma: PrismaService) {}

  // Distinct people with at least one learning event on each day of [from, to].
  async dailyActive(orgId: string, from: Date, to: Date, teamId?: string) {
    const rows = await this.prisma.$queryRaw<{ day: Date; count: bigint }[]>(Prisma.sql`
      SELECT date_trunc('day', e.created_at)::date AS day, COUNT(DISTINCT e.user_id) AS count
      FROM learning_events e
      JOIN users u ON u.id = e.user_id
      WHERE e.org_id = ${orgId} AND u.deleted_at IS NULL
        AND e.created_at >= ${from} AND e.created_at < ${new Date(to.getTime() + DAY_MS)}
        ${teamId ? Prisma.sql`AND EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id = ${teamId})` : Prisma.empty}
      GROUP BY 1`);
    const byDay = new Map(rows.map((r) => [isoDay(r.day), Number(r.count)]));
    const days: { date: string; count: number }[] = [];
    for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
      days.push({ date: isoDay(new Date(t)), count: byDay.get(isoDay(new Date(t))) ?? 0 });
    }
    return days;
  }

  async activeInRange(orgId: string, from: Date, to: Date, teamId?: string) {
    const rows = await this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT COUNT(DISTINCT e.user_id) AS count
      FROM learning_events e
      JOIN users u ON u.id = e.user_id
      WHERE e.org_id = ${orgId} AND u.deleted_at IS NULL
        AND e.created_at >= ${from} AND e.created_at < ${new Date(to.getTime() + DAY_MS)}
        ${teamId ? Prisma.sql`AND EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id = ${teamId})` : Prisma.empty}`);
    return Number(rows[0]?.count ?? 0);
  }

  async overview(orgId: string, query: OverviewQueryDto, namedResults: boolean) {
    const days = query.days ?? 30;
    const to = startOfToday();
    const from = new Date(to.getTime() - (days - 1) * DAY_MS);
    const previousFrom = new Date(from.getTime() - days * DAY_MS);
    const previousTo = new Date(from.getTime() - DAY_MS);

    const enrollmentWhere: Prisma.EnrollmentWhereInput = {
      course: { orgId, ...(query.courseId && { id: query.courseId }) },
      user: { deletedAt: null, deactivatedAt: null, ...(query.teamId && { teamMemberships: { some: { teamId: query.teamId } } }) },
    };
    const [found, courses, teams, dau, active, previousActive, eventCount] = await Promise.all([
      this.prisma.enrollment.findMany({
        where: enrollmentWhere,
        select: { courseId: true, status: true, progressPct: true, user: { select: { teamMemberships: { select: { teamId: true } } } } },
      }),
      this.prisma.course.findMany({
        where: { orgId, ...(query.courseId && { id: query.courseId }) },
        select: { id: true, title: true, status: true },
      }),
      this.prisma.team.findMany({
        where: { orgId },
        include: { _count: { select: { memberships: { where: { user: { deletedAt: null, deactivatedAt: null } } } } } },
        orderBy: { name: 'asc' },
      }),
      this.dailyActive(orgId, from, to, query.teamId),
      this.activeInRange(orgId, from, to, query.teamId),
      this.activeInRange(orgId, previousFrom, previousTo, query.teamId),
      this.prisma.learningEvent.count({ where: { orgId }, take: 1 }),
    ]);

    // Without named results, a filter that leaves only a few people shows nothing about them, and neither
    // does a course or team row that small (FA3.2.5).
    const enough = (size: number) => namedResults || size >= MIN_GROUP_ANONYMOUS;
    const enrollments = (query.courseId || query.teamId) && !enough(found.length) ? [] : found;

    const summarise = (rows: typeof enrollments) => ({
      enrolled: rows.length,
      completed: rows.filter((e) => e.status === 'completed').length,
      avgProgress: rows.length ? rows.reduce((sum, e) => sum + e.progressPct, 0) / rows.length : 0,
    });
    const all = summarise(enrollments);

    const courseCompletion = courses
      .map((c) => {
        const mine = summarise(enrollments.filter((e) => e.courseId === c.id));
        return {
          courseId: c.id,
          title: c.title,
          enrolledCount: mine.enrolled,
          completedCount: mine.completed,
          avgProgressPct: Math.round(mine.avgProgress),
          status: c.status,
        };
      })
      .filter((row) => enough(row.enrolledCount))
      .sort((a, b) => b.enrolledCount - a.enrolledCount || a.title.localeCompare(b.title));

    const teamRows = teams.filter((t) => enough(t._count.memberships)).map((t) => {
      const mine = summarise(enrollments.filter((e) => e.user.teamMemberships.some((m) => m.teamId === t.id)));
      return { teamId: t.id, name: t.name, learnerCount: t._count.memberships, completionRate: Math.round(mine.completed && mine.enrolled ? (mine.completed / mine.enrolled) * 100 : 0) };
    });

    return {
      activeLearners: active,
      completionRate: pct(all.completed, all.enrolled),
      coursesInProgress: courseCompletion.filter((c) => c.enrolledCount > c.completedCount).length,
      dau,
      courseCompletion,
      period: { from: isoDay(from), to: isoDay(to), days },
      previous: await this.previous(orgId, from, query, namedResults, { previousActive, now: all, inProgress: courseCompletion.filter((c) => c.enrolledCount > c.completedCount).length }),
      avgProgressPct: Math.round(all.avgProgress),
      funnel: {
        assigned: all.enrolled,
        started: enrollments.filter((e) => e.status !== 'not_started' || e.progressPct > 0).length,
        halfway: enrollments.filter((e) => e.progressPct >= 50).length,
        completed: all.completed,
      },
      teams: teamRows,
      hasData: enrollments.length > 0 || eventCount > 0,
    };
  }

  // The figures at the start of the period come from the nightly snapshots
  // (CourseCompletionStats). With no snapshot that old, or when filtering by
  // team (snapshots are per course), they equal today's, so the UI shows no change.
  private async previous(
    orgId: string,
    from: Date,
    query: OverviewQueryDto,
    namedResults: boolean,
    current: { previousActive: number; now: { enrolled: number; completed: number; avgProgress: number }; inProgress: number },
  ) {
    const fallback = {
      activeLearners: current.previousActive,
      completionRate: pct(current.now.completed, current.now.enrolled),
      coursesInProgress: current.inProgress,
      avgProgressPct: Math.round(current.now.avgProgress),
    };
    // The snapshots are not filtered by group size.
    if (query.teamId || (query.courseId && !namedResults)) return fallback;

    const rows = await this.prisma.courseCompletionStats.findMany({
      where: { course: { orgId, ...(query.courseId && { id: query.courseId }) }, date: { lte: from } },
      orderBy: { date: 'desc' },
    });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) if (!latest.has(row.courseId)) latest.set(row.courseId, row);
    const snaps = [...latest.values()];
    if (snaps.length === 0) return fallback;
    const enrolled = snaps.reduce((s, r) => s + r.enrolledCount, 0);
    const completed = snaps.reduce((s, r) => s + r.completedCount, 0);
    return {
      activeLearners: current.previousActive,
      completionRate: pct(completed, enrolled),
      coursesInProgress: snaps.filter((r) => r.enrolledCount > r.completedCount).length,
      avgProgressPct: enrolled ? Math.round(snaps.reduce((s, r) => s + r.avgProgressPct * r.enrolledCount, 0) / enrolled) : 0,
    };
  }
}
