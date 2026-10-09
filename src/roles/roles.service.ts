import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { apiError } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoleDto, PermissionDto, UpdateRoleDto } from './dto/role.dto';

const SYSTEM_NAMES = ['admin', 'manager', 'learner'];

type RoleRow = Prisma.RoleGetPayload<{ include: { rolePermissions: { include: { permission: true } } } }>;

// Company-defined roles (FA5.1.9). The three system roles are shared and
// read-only; a custom role grants exactly the permissions it lists.
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  permissions() {
    return this.prisma.permission.findMany({ select: { resource: true, action: true }, orderBy: [{ resource: 'asc' }, { action: 'asc' }] });
  }

  async list(orgId: string) {
    const roles = await this.prisma.role.findMany({
      where: { OR: [{ orgId }, { orgId: null }] },
      include: { rolePermissions: { include: { permission: true } } },
    });
    const counts = await this.prisma.userRole.groupBy({ by: ['roleId'], where: { user: { orgId, deletedAt: null } }, _count: { _all: true } });
    const userCount = new Map(counts.map((c) => [c.roleId, c._count._all]));
    return roles
      .sort((a, b) => Number(a.orgId !== null) - Number(b.orgId !== null) || SYSTEM_NAMES.indexOf(a.name) - SYSTEM_NAMES.indexOf(b.name) || a.name.localeCompare(b.name))
      .map((r) => this.view(r, userCount.get(r.id) ?? 0));
  }

  async create(orgId: string, actorId: string, dto: CreateRoleDto) {
    const name = this.cleanName(dto.name);
    await this.assertNameFree(orgId, name);
    const permissionIds = await this.permissionIds(dto.permissions);
    try {
      const role = await this.prisma.role.create({
        data: { orgId, name, baseRole: dto.basedOn, rolePermissions: { create: permissionIds.map((permissionId) => ({ permissionId })) } },
        include: { rolePermissions: { include: { permission: true } } },
      });
      await this.audit.log({ orgId, userId: actorId, action: 'role.created', objectType: 'role', objectId: role.id, details: { name } });
      return this.view(role, 0);
    } catch (err) {
      throw this.nameTaken(err);
    }
  }

  async update(orgId: string, actorId: string, id: string, dto: UpdateRoleDto) {
    await this.findCustom(orgId, id);
    if (dto.name !== undefined) await this.assertNameFree(orgId, this.cleanName(dto.name), id);
    const permissionIds = dto.permissions && (await this.permissionIds(dto.permissions));
    try {
      const role = await this.prisma.role.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: this.cleanName(dto.name) }),
          ...(dto.basedOn && { baseRole: dto.basedOn }),
          ...(permissionIds && { rolePermissions: { deleteMany: {}, create: permissionIds.map((permissionId) => ({ permissionId })) } }),
        },
        include: { rolePermissions: { include: { permission: true } } },
      });
      await this.audit.log({ orgId, userId: actorId, action: 'role.updated', objectType: 'role', objectId: id, details: { name: role.name } });
      return this.view(role, await this.prisma.userRole.count({ where: { roleId: id, user: { deletedAt: null } } }));
    } catch (err) {
      throw this.nameTaken(err);
    }
  }

  async remove(orgId: string, actorId: string, id: string) {
    const role = await this.findCustom(orgId, id);
    if (await this.prisma.userRole.count({ where: { roleId: id, user: { deletedAt: null } } })) {
      throw apiError(HttpStatus.CONFLICT, 'role_in_use', 'People still have this role. Give them another role first.');
    }
    await this.prisma.role.delete({ where: { id } });
    await this.audit.log({ orgId, userId: actorId, action: 'role.deleted', objectType: 'role', objectId: id, details: { name: role.name } });
  }

  private async findCustom(orgId: string, id: string) {
    const role = await this.prisma.role.findFirst({ where: { id, OR: [{ orgId }, { orgId: null }] } });
    if (!role) throw apiError(HttpStatus.NOT_FOUND, 'role_not_found', 'Role not found.');
    if (!role.orgId) throw apiError(HttpStatus.FORBIDDEN, 'system_role', 'The built-in roles cannot be changed.');
    return role;
  }

  private cleanName(raw: string) {
    const name = raw.trim();
    if (!name) throw apiError(HttpStatus.BAD_REQUEST, 'invalid_role_name', 'Give the role a name.');
    if (SYSTEM_NAMES.includes(name.toLowerCase())) throw apiError(HttpStatus.CONFLICT, 'role_name_taken', 'This name is used by a built-in role.');
    return name;
  }

  // The database key is case-sensitive; "Trainer" and "trainer" would look the same to people.
  private async assertNameFree(orgId: string, name: string, exceptId?: string) {
    const clash = await this.prisma.role.findFirst({ where: { orgId, name: { equals: name, mode: 'insensitive' }, ...(exceptId && { id: { not: exceptId } }) } });
    if (clash) throw apiError(HttpStatus.CONFLICT, 'role_name_taken', 'A role with this name already exists.');
  }

  private nameTaken(err: unknown) {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
      ? apiError(HttpStatus.CONFLICT, 'role_name_taken', 'A role with this name already exists.')
      : err;
  }

  private async permissionIds(requested: PermissionDto[]) {
    const known = await this.prisma.permission.findMany({ where: { OR: requested.map(({ resource, action }) => ({ resource, action })) } });
    const unique = new Set(requested.map((p) => `${p.resource}:${p.action}`));
    if (known.length !== unique.size) throw apiError(HttpStatus.BAD_REQUEST, 'unknown_permission', 'One or more permissions do not exist.');
    return known.map((p) => p.id);
  }

  private view(role: RoleRow, userCount: number) {
    return {
      id: role.id,
      name: role.name,
      kind: role.orgId ? ('custom' as const) : ('system' as const),
      basedOn: role.baseRole ?? role.name,
      permissions: role.rolePermissions.map((rp) => ({ resource: rp.permission.resource, action: rp.permission.action })),
      userCount,
    };
  }
}
