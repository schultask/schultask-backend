import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTeamDto } from './dto/create-team.dto';
import { ListUsersDto } from './dto/list-users.dto';

const PAGE_SIZE = 12;
const ROLE_ORDER = ['admin', 'manager', 'learner'] as const;
type Role = (typeof ROLE_ORDER)[number];

const highestRole = (names: string[]): Role => ROLE_ORDER.find((r) => names.includes(r)) ?? 'learner';

// People and teams for the admin screens. A person row carries progress
// totals only (counts and an average), never quiz answers or per-question
// results: "your admin sees progress, never your answers".
@Injectable()
export class PeopleService {
  constructor(private readonly prisma: PrismaService) {}

  async teams(orgId: string) {
    const teams = await this.prisma.team.findMany({
      where: { orgId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { members: { where: { deletedAt: null } } } } },
    });
    return teams.map((t) => ({ id: t.id, name: t.name, memberCount: t._count.members }));
  }

  async createTeam(orgId: string, dto: CreateTeamDto) {
    const name = dto.name.trim();
    try {
      const team = await this.prisma.team.create({ data: { orgId, name } });
      return { id: team.id, name: team.name, memberCount: 0 };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A team with this name already exists');
      }
      throw err;
    }
  }

  // Active people first (by name), then pending invites, paged as one list.
  async list(orgId: string, query: ListUsersDto) {
    const page = query.page ?? 1;
    const q = query.q?.trim();
    const offset = (page - 1) * PAGE_SIZE;

    const userWhere: Prisma.UserWhereInput = {
      orgId,
      deletedAt: null,
      ...(query.teamId && { teamId: query.teamId }),
      ...(query.role && { userRoles: { some: { role: { name: query.role } } } }),
      ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] }),
    };
    const inviteWhere: Prisma.InviteWhereInput = {
      orgId,
      acceptedAt: null,
      expiresAt: { gt: new Date() },
      ...(query.teamId && { teamId: query.teamId }),
      ...(query.role && { role: query.role }),
      ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] }),
    };

    const [userTotal, inviteTotal, teamsTotal] = await Promise.all([
      this.prisma.user.count({ where: userWhere }),
      this.prisma.invite.count({ where: inviteWhere }),
      this.prisma.team.count({ where: { orgId } }),
    ]);

    const users = await this.prisma.user.findMany({
      where: userWhere,
      orderBy: { name: 'asc' },
      skip: Math.min(offset, userTotal),
      take: PAGE_SIZE,
      select: { id: true, name: true, email: true, team: { select: { id: true, name: true } }, userRoles: { select: { role: { select: { name: true } } } } },
    });
    const inviteSlots = PAGE_SIZE - users.length;
    const invites =
      inviteSlots > 0
        ? await this.prisma.invite.findMany({
            where: inviteWhere,
            orderBy: { email: 'asc' },
            skip: Math.max(offset - userTotal, 0),
            take: inviteSlots,
            include: { team: { select: { id: true, name: true } } },
          })
        : [];

    const ids = users.map((u) => u.id);
    const [targets, enrollments, activity] = await Promise.all([
      this.prisma.assignmentTarget.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _count: { _all: true } }),
      this.prisma.enrollment.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _avg: { progressPct: true } }),
      this.prisma.learningEvent.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _max: { createdAt: true } }),
    ]);
    const assigned = new Map(targets.map((t) => [t.userId, t._count._all]));
    const progress = new Map(enrollments.map((e) => [e.userId, e._avg.progressPct]));
    const lastActive = new Map(activity.map((a) => [a.userId, a._max.createdAt]));

    return {
      items: [
        ...users.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: highestRole(u.userRoles.map((ur) => ur.role.name)),
          team: u.team,
          assignedCount: assigned.get(u.id) ?? 0,
          avgProgressPct: progress.get(u.id) == null ? null : Math.round(progress.get(u.id)!),
          lastActiveAt: lastActive.get(u.id)?.toISOString() ?? null,
          status: 'active' as const,
        })),
        ...invites.map((i) => ({
          id: i.id,
          name: i.name ?? i.email,
          email: i.email,
          role: highestRole([i.role]),
          team: i.team,
          assignedCount: 0,
          avgProgressPct: null,
          lastActiveAt: null,
          status: 'invited' as const,
        })),
      ],
      total: userTotal + inviteTotal,
      page,
      pageSize: PAGE_SIZE,
      teamsTotal,
    };
  }
}
