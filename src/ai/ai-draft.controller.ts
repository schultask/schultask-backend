import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { AiDraftService } from './ai-draft.service';
import { AiDraftDto } from './dto/ai-draft.dto';

@Controller('courses')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class AiDraftController {
  constructor(private readonly drafts: AiDraftService) {}

  @Post('ai-draft')
  @CheckAbility('create', 'Course')
  start(@CurrentUser() user: CurrentUserPayload, @Body() dto: AiDraftDto) {
    return this.drafts.start(user, dto);
  }

  // The author approved the outline. The AI now writes the lessons of the course as it stands.
  @Post(':id/ai-draft/write')
  @CheckAbility('update', 'Course')
  write(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.drafts.writeApproved(user, id);
  }
}
