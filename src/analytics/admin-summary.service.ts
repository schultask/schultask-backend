import { isFromEarlierRun } from '../assignments/runs';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OverviewService } from './overview.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const startOfToday = () => new Date(isoDay(new Date()));
const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10);

// "Jonas Weber" -> "Jonas W." — the dashboard shows first name and last initial.
const shortName = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
};

export type OnboardingStep = 'add_team' | 'pick_course' | 'assign';

@Injectable()
export class AdminSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly overview: OverviewService,
  ) {}

  // The setup checklist for a new company, derived from what exists: people
  // invited, a course ready, a first assignment sent.
  async onboarding(orgId: string) {
    const [org, invites, firstCourse, firstAssignment] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
      this.prisma.invite.findMany({ where: { orgId }, select: { acceptedAt: true, expiresAt: true } }),
      this.prisma.course.findFirst({ where: { orgId, status: 'published' }, orderBy: { publishedAt: 'asc' }, select: { id: true, title: true } }),
      this.prisma.assignment.findFirst({ where: { orgId }, orderBy: { createdAt: 'asc' }, include: { _count: { select: { targets: true } } } }),
    ]);
    const now = new Date();
    const accepted = invites.filter((i) => i.acceptedAt).length;
    const pending = invites.filter((i) => !i.acceptedAt && i.expiresAt > now).length;
    const steps = [
      { step: 'add_team' as const, done: invites.length > 0, result: invites.length > 0 ? `${invites.length} ${invites.length === 1 ? 'person' : 'people'} invited` : null },
      { step: 'pick_course' as const, done: !!firstCourse, result: firstCourse ? `${firstCourse.title} added` : null },
      {
        step: 'assign' as const,
        done: !!firstAssignment,
        result: firstAssignment ? `First assignment sent to ${firstAssignment._count.targets} ${firstAssignment._count.targets === 1 ? 'person' : 'people'}` : null,
      },
    ];
    return {
      skipped: org.onboardingSkipped,
      steps,
      invites: { sent: invites.length, accepted, pending },
      licensedCourseId: firstCourse?.id ?? null,
    };
  }

  async skipOnboarding(orgId: string) {
    await this.prisma.organization.update({ where: { id: orgId }, data: { onboardingSkipped: true } });
  }

  async summary(orgId: string, namedResults: boolean) {
    const today = startOfToday();
    const quarterStart = new Date(Date.UTC(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) * 3, 1));
    const quarterEnd = new Date(Date.UTC(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) * 3 + 3, 1));
    const monthAgo = new Date(today.getTime() - 30 * DAY_MS);
    const twoMonthsAgo = new Date(today.getTime() - 60 * DAY_MS);

    const [org, learnerCount, targets, publishedCourses, aiDraftsWaiting, onboarding, activeNow, activeBefore, newlyPublished] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
      this.prisma.user.count({ where: { orgId, deletedAt: null, deactivatedAt: null } }),
      this.prisma.assignmentTarget.findMany({
        where: {
          assignment: { orgId, OR: [{ createdAt: { gte: quarterStart, lt: quarterEnd } }, { dueDate: { gte: quarterStart, lt: quarterEnd } }] },
          user: { deletedAt: null, deactivatedAt: null },
        },
        include: { assignment: { select: { courseId: true, dueDate: true } } },
      }),
      this.prisma.course.count({ where: { orgId, status: 'published' } }),
      this.prisma.course.count({ where: { orgId, status: 'draft', aiGenerated: true } }),
      this.onboarding(orgId),
      this.overview.activeInRange(orgId, monthAgo, today),
      this.overview.activeInRange(orgId, twoMonthsAgo, new Date(monthAgo.getTime() - DAY_MS)),
      this.prisma.course.count({ where: { orgId, publishedAt: { gte: monthAgo } } }),
    ]);

    const enrollments = targets.length
      ? await this.prisma.enrollment.findMany({
          where: { OR: targets.map((t) => ({ userId: t.userId, courseId: t.assignment.courseId })) },
          select: { userId: true, courseId: true, status: true, cycleStartedAt: true },
        })
      : [];
    const byPair = new Map(enrollments.map((e) => [`${e.userId}:${e.courseId}`, e]));
    let completed = 0;
    let overdue = 0;
    let newOverdue = 0;
    for (const t of targets) {
      const enrollment = byPair.get(`${t.userId}:${t.assignment.courseId}`);
      if (enrollment?.status === 'completed' || isFromEarlierRun(t.assignment.dueDate, enrollment)) completed++;
      else if (t.assignment.dueDate && t.assignment.dueDate < today) {
        overdue++;
        if (t.assignment.dueDate >= monthAgo) newOverdue++;
      }
    }
    const completionRate = pct(completed, targets.length);
    const previousRate = await this.completionRateAround(orgId, monthAgo);
    const quarterLabel = `${today.getUTCFullYear()}-Q${Math.floor(today.getUTCMonth() / 3) + 1}`;

    return {
      company: { name: org.name, learnerCount },
      quarter: { label: quarterLabel, assigned: targets.length, completed, inProgress: targets.length - completed - overdue, overdue },
      completionRate,
      overdueAssignments: overdue,
      publishedCourses,
      aiDraftsWaiting,
      delta: {
        activeLearnersPct: activeBefore === 0 ? (activeNow > 0 ? 100 : 0) : Math.round(((activeNow - activeBefore) / activeBefore) * 100),
        completionRatePts: previousRate === null ? 0 : Math.round((completionRate - previousRate) * 10) / 10,
        newOverdue,
        newPublishedCourses: newlyPublished,
      },
      recentActivity: (await this.recentActivity(orgId, today, monthAgo)).map((item) => (namedResults ? item : { ...item, actorName: null })),
      onboarding: onboarding.steps.every((s) => s.done) ? null : onboarding,
    };
  }

  // Org completion rate from the nightly snapshot nearest before `date`; null
  // when there is no snapshot that old.
  private async completionRateAround(orgId: string, date: Date) {
    const rows = await this.prisma.courseCompletionStats.findMany({
      where: { course: { orgId }, date: { lte: date } },
      orderBy: { date: 'desc' },
    });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) if (!latest.has(row.courseId)) latest.set(row.courseId, row);
    const snaps = [...latest.values()];
    const enrolled = snaps.reduce((s, r) => s + r.enrolledCount, 0);
    return enrolled === 0 ? null : pct(snaps.reduce((s, r) => s + r.completedCount, 0), enrolled);
  }

  private async recentActivity(orgId: string, today: Date, since: Date) {
    const [completions, assignments, drafts, overdueTargets] = await Promise.all([
      this.prisma.learningEvent.findMany({
        where: { orgId, verb: 'course_completed', createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: { user: { select: { name: true } } },
      }),
      this.prisma.assignment.findMany({
        where: { orgId, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: { course: { select: { title: true } }, _count: { select: { targets: true } } },
      }),
      this.prisma.course.findMany({
        where: { orgId, status: 'draft', aiGenerated: true, updatedAt: { gte: since } },
        orderBy: { updatedAt: 'desc' },
        take: 3,
        select: { id: true, title: true, updatedAt: true },
      }),
      this.prisma.assignmentTarget.findMany({
        where: { assignment: { orgId, dueDate: { lt: today, gte: since } }, user: { deletedAt: null, deactivatedAt: null } },
        include: { user: { select: { name: true } }, assignment: { select: { courseId: true, dueDate: true, course: { select: { title: true } } } } },
        take: 50,
      }),
    ]);

    const courseTitles = new Map(
      (await this.prisma.course.findMany({ where: { id: { in: completions.map((c) => c.objectId) } }, select: { id: true, title: true } })).map((c) => [c.id, c.title]),
    );
    const enrolled = overdueTargets.length
      ? await this.prisma.enrollment.findMany({ where: { OR: overdueTargets.map((t) => ({ userId: t.userId, courseId: t.assignment.courseId })) } })
      : [];
    const byPair = new Map(enrolled.map((e) => [`${e.userId}:${e.courseId}`, e]));

    const items = [
      ...completions.map((e) => ({
        id: `course_completed:${e.id}`,
        type: 'course_completed' as const,
        at: e.createdAt.toISOString(),
        actorName: shortName(e.user.name),
        courseTitle: courseTitles.get(e.objectId) ?? null,
        count: null,
        daysOverdue: null,
      })),
      ...assignments.map((a) => ({
        id: `learners_assigned:${a.id}`,
        type: 'learners_assigned' as const,
        at: a.createdAt.toISOString(),
        actorName: null,
        courseTitle: a.course.title,
        count: a._count.targets,
        daysOverdue: null,
      })),
      ...drafts.map((c) => ({
        id: `ai_draft_ready:${c.id}`,
        type: 'ai_draft_ready' as const,
        at: c.updatedAt.toISOString(),
        actorName: null,
        courseTitle: c.title,
        count: null,
        daysOverdue: null,
      })),
      ...overdueTargets
        .filter((t) => {
          const enrollment = byPair.get(`${t.userId}:${t.assignment.courseId}`);
          return enrollment?.status !== 'completed' && !isFromEarlierRun(t.assignment.dueDate, enrollment);
        })
        .sort((a, b) => b.assignment.dueDate!.getTime() - a.assignment.dueDate!.getTime())
        .slice(0, 3)
        .map((t) => ({
          id: `learner_overdue:${t.assignmentId}:${t.userId}`,
          type: 'learner_overdue' as const,
          at: t.assignment.dueDate!.toISOString(),
          actorName: shortName(t.user.name),
          courseTitle: t.assignment.course.title,
          count: null,
          daysOverdue: Math.floor((today.getTime() - t.assignment.dueDate!.getTime()) / DAY_MS),
        })),
    ];
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  }
}
