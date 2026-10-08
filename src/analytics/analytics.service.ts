import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from '../courses/courses.service';

const DAU_WINDOW_DAYS = 30;

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
  ) {}

  // No CASL scoping applies here (SCOPE_STRATEGY['analytics'] = 'none') —
  // orgId comes from the caller's JWT only, never a request param. This is
  // the actual org boundary for this endpoint; there is no accessibleBy()
  // safety net behind it the way list endpoints have.
  async orgOverview(orgId: string) {
    const since = new Date(Date.now() - DAU_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const dauRows = await this.prisma.dailyActiveUsers.findMany({
      where: { orgId, date: { gte: since } },
      orderBy: { date: 'asc' },
    });

    const allStats = await this.prisma.courseCompletionStats.findMany({
      where: { course: { orgId } },
      orderBy: { date: 'desc' },
      include: { course: { select: { title: true } } },
    });
    // Latest snapshot per course: allStats is already date-desc, so the
    // first row seen per courseId is its latest.
    const latestByCourse = new Map<string, (typeof allStats)[number]>();
    for (const row of allStats) {
      if (!latestByCourse.has(row.courseId)) latestByCourse.set(row.courseId, row);
    }
    const courseCompletion = [...latestByCourse.values()].map((row) => ({
      courseId: row.courseId,
      title: row.course.title,
      enrolledCount: row.enrolledCount,
      completedCount: row.completedCount,
      avgProgressPct: row.avgProgressPct,
    }));

    const totalEnrolled = courseCompletion.reduce((sum, c) => sum + c.enrolledCount, 0);
    const totalCompleted = courseCompletion.reduce((sum, c) => sum + c.completedCount, 0);

    return {
      activeLearners: dauRows.at(-1)?.userCount ?? 0,
      completionRate: totalEnrolled === 0 ? 0 : (totalCompleted / totalEnrolled) * 100,
      coursesInProgress: courseCompletion.filter((c) => c.enrolledCount > c.completedCount).length,
      dau: dauRows.map((row) => ({ date: row.date.toISOString().slice(0, 10), count: row.userCount })),
      courseCompletion,
    };
  }

  // Real, ownership-derived data (Assignment.dueDate + Enrollment.status) —
  // deliberately not a points/streak leaderboard, which this schema has no
  // data for. Ranks assignments whose due date has passed and whose
  // enrollment still isn't completed, worst-overdue first, so an admin sees
  // who needs a nudge before a compliance deadline, not who's "winning".
  // Same org boundary as orgOverview: orgId comes from the caller's JWT via
  // the Assignment relation, never a request param.
  async needsAttention(orgId: string, limit = 10) {
    const now = new Date();
    const overdueTargets = await this.prisma.assignmentTarget.findMany({
      where: { assignment: { orgId, dueDate: { lt: now } } },
      include: {
        user: { select: { id: true, name: true } },
        assignment: { select: { dueDate: true, course: { select: { id: true, title: true } } } },
      },
    });
    if (overdueTargets.length === 0) return [];

    const userIds = [...new Set(overdueTargets.map((t) => t.userId))];
    const courseIds = [...new Set(overdueTargets.map((t) => t.assignment.course.id))];
    const enrollments = await this.prisma.enrollment.findMany({
      where: { userId: { in: userIds }, courseId: { in: courseIds } },
      select: { userId: true, courseId: true, status: true, progressPct: true },
    });
    const enrollmentByPair = new Map(enrollments.map((e) => [`${e.userId}:${e.courseId}`, e]));

    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    return overdueTargets
      .map((t) => {
        const enrollment = enrollmentByPair.get(`${t.userId}:${t.assignment.course.id}`);
        return {
          userId: t.user.id,
          userName: t.user.name,
          courseId: t.assignment.course.id,
          courseTitle: t.assignment.course.title,
          dueDate: t.assignment.dueDate!.toISOString().slice(0, 10),
          daysOverdue: Math.floor((now.getTime() - t.assignment.dueDate!.getTime()) / MS_PER_DAY),
          progressPct: enrollment?.progressPct ?? 0,
          status: enrollment?.status ?? 'not_started',
        };
      })
      .filter((row) => row.status !== 'completed')
      .sort((a, b) => b.daysOverdue - a.daysOverdue)
      .slice(0, limit);
  }

  // findCourseOrThrow enforces the cross-org 404 — a bare
  // `courseCompletionStats.findMany({ where: { courseId } })` would happily
  // return another org's numbers to a caller who only has the *type*-level
  // `analytics:view_org` permission, since Analytics itself has no
  // accessibleBy() scoping.
  async courseStats(ability: AppAbility, courseId: string) {
    await this.courses.findCourseOrThrow(ability, courseId, 'read');
    const rows = await this.prisma.courseCompletionStats.findMany({
      where: { courseId },
      orderBy: { date: 'asc' },
    });
    return rows.map((row) => ({
      date: row.date.toISOString().slice(0, 10),
      enrolledCount: row.enrolledCount,
      completedCount: row.completedCount,
      avgProgressPct: row.avgProgressPct,
    }));
  }

  // Ownership-scoped (userId comes from the caller's own JWT, same as
  // EnrollmentsService's /enrollments/me) — unlike orgOverview/needsAttention
  // this has no `view_org` gate, since it's a learner's own dashboard stat,
  // not an admin view. Derived live from LearningEvent (no rollup table for
  // this — 7 days of raw events is cheap to aggregate on read), zero-filled
  // so the chart always has 7 points even on quiet days.
  async weeklyActivity(userId: string) {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - 6);

    const events = await this.prisma.learningEvent.findMany({
      where: { userId, createdAt: { gte: since } },
      select: { createdAt: true },
    });

    const counts = new Map<string, number>();
    for (const event of events) {
      const day = event.createdAt.toISOString().slice(0, 10);
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }

    const days: { date: string; count: number }[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(since);
      d.setUTCDate(since.getUTCDate() + i);
      const key = d.toISOString().slice(0, 10);
      days.push({ date: key, count: counts.get(key) ?? 0 });
    }
    return days;
  }
}
