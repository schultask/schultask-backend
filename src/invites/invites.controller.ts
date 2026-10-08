import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AcceptInviteDto } from './dto/accept-invite.dto';
import { CreateInvitesDto } from './dto/create-invites.dto';
import { InvitesService } from './invites.service';

@Controller('invites')
export class InvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Post()
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('invite', 'User')
  create(@CurrentUser() user: CurrentUserPayload, @Body() dto: CreateInvitesDto) {
    return this.invites.create(user.orgId, user.id, dto);
  }

  @Get(':token')
  preview(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  @Post(':token/accept')
  @HttpCode(200)
  accept(@Param('token') token: string, @Body() dto: AcceptInviteDto) {
    return this.invites.accept(token, dto);
  }
}
