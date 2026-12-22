import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { CreateRoleDto, UpdateRoleDto } from './dto/role.dto';
import { RolesService } from './roles.service';

@Controller()
@UseGuards(JwtAuthGuard, AbilityGuard)
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('permissions')
  @CheckAbility('read', 'Role')
  permissions() {
    return this.roles.permissions();
  }

  @Get('roles')
  @CheckAbility('read', 'Role')
  list(@CurrentUser() user: CurrentUserPayload) {
    return this.roles.list(user.orgId);
  }

  @Post('roles')
  @CheckAbility('create', 'Role')
  create(@CurrentUser() user: CurrentUserPayload, @Body() dto: CreateRoleDto) {
    return this.roles.create(user.orgId, user.id, dto);
  }

  @Patch('roles/:id')
  @CheckAbility('update', 'Role')
  update(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: UpdateRoleDto) {
    return this.roles.update(user.orgId, user.id, id, dto);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @CheckAbility('delete', 'Role')
  remove(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.roles.remove(user.orgId, user.id, id);
  }
}
