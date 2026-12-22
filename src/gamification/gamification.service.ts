import { createHmac } from 'crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { streakDays } from '../assignments/learner-activity';
import { PrismaService } from '../prisma/prisma.service';

// Points come straight from the learning events (no separate ledger):
// 20 per lesson finished, 30 per quiz passed, 100 per course finished.
const POINTS = { lesson_completed: 20, quiz_passed: 30, course_completed: 100 } as const;
const WEEKLY_GOAL_DAYS = 5;
const TOP = 10;

const initialsOf = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
  return letters.map((p) => p[0].toUpperCase()).join('') || '?';
};

@Injectable()
export class GamificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  // Points per user for the given users, counting each lesson, quiz and
  // course once however often the event was sent.
  private async pointsFor(userIds: string[]) {
    const rows = await this.prisma.learningEvent.findMany({
      where: {
        userId: { in: userIds },
        OR: [
          { verb: { in: ['lesson_completed', 'course_completed'] } },
          { verb: 'quiz_submitted', result: { path: ['passed'], equals: true } as Prisma.JsonNullableFilter },
        ],
      },
      distinct: ['userId', 'verb', 'objectId'],
      select: { userId: true, verb: true },
    });
    const points = new Map(userIds.map((id) => [id, 0]));
    for (const { userId, verb } of rows) {
      const gain = verb === 'quiz_submitted' ? POINTS.quiz_passed : POINTS[verb as 'lesson_completed' | 'course_completed'];
      points.set(userId, (points.get(userId) ?? 0) + gain);
    }
    return points;
  }

  async mine(userId: string) {
    const points = (await this.pointsFor([userId])).get(userId) ?? 0;
    return { points, weeklyGoalDays: WEEKLY_GOAL_DAYS, streakDays: await streakDays(this.prisma, userId) };
  }

  // The server decides what each name looks like: others' full names leave
  // only under the company policy or their own opt-in; no user ids are sent.
  async leaderboard(userId: string, orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (!org.leaderboardEnabled) throw new NotFoundException('Not Found');

    const users = await this.prisma.user.findMany({
      where: { orgId, deletedAt: null, deactivatedAt: null },
      select: { id: true, name: true, leaderboardOptIn: true },
    });
    const points = await this.pointsFor(users.map((u) => u.id));
    const ranked = users
      .map((u) => ({ ...u, points: points.get(u.id) ?? 0 }))
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
      .map((u, i) => ({ ...u, rank: i + 1 }));

    const shownName = (u: (typeof ranked)[number]) =>
      org.leaderboardPolicy === 'full_names' || (org.leaderboardPolicy === 'opt_in' && u.leaderboardOptIn);
    const entry = (u: (typeof ranked)[number]) => {
      const initials = initialsOf(u.name);
      const isCurrentUser = u.id === userId;
      return {
        entryId: 'lb_' + createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET')).update(`${orgId}:${u.id}`).digest('hex').slice(0, 12),
        rank: u.rank,
        displayName: isCurrentUser || shownName(u) ? u.name : initials.split('').join('.') + '.',
        initials,
        points: u.points,
        isCurrentUser,
      };
    };

    const me = ranked.find((u) => u.id === userId);
    if (!me) throw new NotFoundException('Not Found');
    const top = ranked.filter((u) => u.points > 0).slice(0, TOP);
    const visible = top.some((u) => u.id === me.id) ? top : [...top, me];
    return {
      policy: org.leaderboardPolicy,
      scope: 'company' as const,
      me: { rank: me.rank, points: me.points, showMyName: shownName(me) },
      entries: visible.map(entry),
    };
  }
}
