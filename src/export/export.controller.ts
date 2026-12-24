import { Controller, Get, Param, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { ExportService } from './export.service';

type AbilityRequest = { ability: AppAbility };

@Controller('courses/:id/export')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class ExportController {
  constructor(private readonly exportService: ExportService) {}

  // The package holds the answer key, so this is an authoring route.
  @Get('scorm12')
  @CheckAbility('update', 'Course')
  async exportScorm12(@Req() req: AbilityRequest, @Param('id') id: string, @Res() res: Response) {
    const { archive, filename } = await this.exportService.buildScorm12Package(req.ability, id);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    archive.pipe(res);
  }
}
