import { PublishedCourseAuditInterceptor } from '../audit/published-course-audit.interceptor';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AppAbility } from '../casl/casl-ability.factory';
import { CoursesService } from './courses.service';
import { CreateBlockDto } from './dto/create-block.dto';
import { UpdateBlockDto } from './dto/update-block.dto';
import { ReorderDto } from './dto/reorder.dto';

type AbilityRequest = { ability: AppAbility };

// Same cap and same reasoning as the old lessons.controller.ts version this
// replaced — see MAX_LESSON_MEDIA_BYTES' original comment in PROGRESS.md's
// Phase 12 notes.
const MAX_BLOCK_MEDIA_BYTES = 25 * 1024 * 1024;

// A lesson's actual content — scoped one level below lessons: module ->
// course -> ability, same pattern LessonsController uses.
import { AnswerQuestionDto } from '../assignments/dto/answer-question.dto';

@Controller('modules/:moduleId/lessons/:lessonId/blocks')
@UseGuards(JwtAuthGuard, AbilityGuard)
@UseInterceptors(PublishedCourseAuditInterceptor)
export class LessonBlocksController {
  constructor(private readonly courses: CoursesService) {}

  @Post()
  @CheckAbility('update', 'Course')
  create(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Body() dto: CreateBlockDto,
  ) {
    return this.courses.createBlock(req.ability, moduleId, lessonId, dto);
  }

  // The author's preview of a practice block. It answers like the learner route, without an enrollment.
  @Post(':blockId/practice-answer')
  @HttpCode(200)
  @CheckAbility('update', 'Course')
  practiceAnswer(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Body() dto: AnswerQuestionDto,
  ) {
    return this.courses.practiceAnswer(req.ability, moduleId, lessonId, blockId, dto);
  }

  // Declared before `:blockId` — a literal segment must be registered ahead
  // of the param route or it gets matched as a blockId instead (same
  // ordering requirement as every other reorder route in this codebase).
  @Patch('reorder')
  @CheckAbility('update', 'Course')
  reorder(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Body() dto: ReorderDto,
  ) {
    return this.courses.reorderBlocks(req.ability, moduleId, lessonId, dto);
  }

  @Patch(':blockId')
  @CheckAbility('update', 'Course')
  update(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Body() dto: UpdateBlockDto,
  ) {
    return this.courses.updateBlock(req.ability, moduleId, lessonId, blockId, dto);
  }

  @Delete(':blockId')
  @HttpCode(204)
  @CheckAbility('update', 'Course')
  remove(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
  ) {
    return this.courses.removeBlock(req.ability, moduleId, lessonId, blockId);
  }

  @Post(':blockId/content')
  @CheckAbility('update', 'Course')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BLOCK_MEDIA_BYTES } }))
  setContent(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.courses.setBlockContent(req.ability, moduleId, lessonId, blockId, file);
  }

  // Builder-preview path only, gated the same as every other course:read
  // route in this controller — see CoursesService.getBlockContentStream for
  // why the learner-facing player uses a different, enrollment-scoped route
  // instead of this one.
  @Get(':blockId/content')
  @CheckAbility('read', 'Course')
  async getContent(
    @Req() req: AbilityRequest,
    @Param('moduleId') moduleId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Res() res: Response,
  ) {
    const { stream, contentType } = await this.courses.getBlockContentStream(req.ability, moduleId, lessonId, blockId);
    res.type(contentType);
    stream.pipe(res);
  }
}
