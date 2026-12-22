import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { PublishDto } from './dto/publish.dto';
import { PublishService } from './publish.service';

@Controller('courses')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class StudioController {
  constructor(private readonly publishing: PublishService) {}

  @Post(':id/publish')
  @CheckAbility('publish', 'Course')
  publish(@Req() req: { ability: AppAbility }, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: PublishDto) {
    return this.publishing.publish(req.ability, user, id, dto);
  }
}
