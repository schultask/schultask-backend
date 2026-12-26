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
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { CoursesService } from './courses.service';
import { StudioService } from './studio.service';
import { CourseLockGuard } from './course-lock';
import { CourseCopyService } from './course-copy.service';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';

const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

type AbilityRequest = { ability: AppAbility };

// The authoring view of courses, answer keys and drafts included, so every read needs `update`.
// Learners read through their own enrollment (EnrollmentsController).
@Controller('courses')
@UseGuards(JwtAuthGuard, AbilityGuard)
export class CoursesController {
  constructor(
    private readonly courses: CoursesService,
    private readonly studio: StudioService,
    private readonly copies: CourseCopyService,
  ) {}

  @Post()
  @CheckAbility('create', 'Course')
  create(@CurrentUser() user: CurrentUserPayload, @Body() dto: CreateCourseDto) {
    return this.courses.create(user.orgId, user.id, dto);
  }

  // The way to change a course that learners started: a new draft with the same content.
  @Post(':id/copy')
  @CheckAbility('create', 'Course')
  copy(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.copies.copy(req.ability, user, id);
  }

  @Get()
  @CheckAbility('update', 'Course')
  findAll(@Req() req: AbilityRequest) {
    return this.courses.findAll(req.ability);
  }

  // Declared before ':id' so the id route does not swallow it.
  @Get('studio-home')
  @CheckAbility('create', 'Course')
  studioHome(@Req() req: AbilityRequest) {
    return this.studio.home(req.ability);
  }

  @Get(':id')
  @CheckAbility('update', 'Course')
  findOne(@Req() req: AbilityRequest, @Param('id') id: string) {
    return this.courses.findOne(req.ability, id);
  }

  @Get(':id/studio')
  @CheckAbility('update', 'Course')
  studioReview(@Req() req: AbilityRequest, @Param('id') id: string) {
    return this.studio.review(req.ability, id);
  }

  @Get(':id/publish-checks')
  @CheckAbility('publish', 'Course')
  publishChecks(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.studio.publishChecks(req.ability, user.orgId, id);
  }

  @Patch(':id')
  @UseGuards(CourseLockGuard)
  @CheckAbility('update', 'Course')
  update(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Body() dto: UpdateCourseDto) {
    return this.courses.update(req.ability, user, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  @CheckAbility('delete', 'Course')
  remove(@Req() req: AbilityRequest, @CurrentUser() user: CurrentUserPayload, @Param('id') id: string) {
    return this.courses.remove(req.ability, user, id);
  }

  @Post(':id/thumbnail')
  @UseGuards(CourseLockGuard)
  @CheckAbility('update', 'Course')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_THUMBNAIL_BYTES },
      fileFilter: (_req, file, callback) => {
        if (!file.mimetype.startsWith('image/')) {
          callback(new BadRequestException('Thumbnail must be an image'), false);
          return;
        }
        callback(null, true);
      },
    }),
  )
  setThumbnail(
    @Req() req: AbilityRequest,
    @Param('id') id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.courses.setThumbnail(req.ability, id, file);
  }

  // Proxied through the backend rather than a MinIO presigned URL — MinIO
  // stays internal-only (section 3), consistent with "the backend is the
  // only thing allowed to talk to the data layer."
  @Get(':id/thumbnail')
  @CheckAbility('update', 'Course')
  async getThumbnail(@Req() req: AbilityRequest, @Param('id') id: string, @Res() res: Response) {
    const { stream, contentType } = await this.courses.getThumbnailStream(req.ability, id);
    res.type(contentType);
    stream.pipe(res);
  }
}
