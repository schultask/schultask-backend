import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { GamificationService } from './gamification.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class GamificationController {
  constructor(private readonly gamification: GamificationService) {}

  @Get('me/gamification')
  mine(@CurrentUser() user: CurrentUserPayload) {
    return this.gamification.mine(user.id);
  }

  @Get('leaderboard')
  leaderboard(@CurrentUser() user: CurrentUserPayload) {
    return this.gamification.leaderboard(user.id, user.orgId);
  }
}
