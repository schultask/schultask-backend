import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { UsersModule } from '../users/users.module';
import { CoursesController } from './courses.controller';
import { ModulesController } from './modules.controller';
import { LessonsController } from './lessons.controller';
import { LessonBlocksController } from './lesson-blocks.controller';
import { CoursesService } from './courses.service';
import { StudioService } from './studio.service';
import { LessonVersionsService } from './lesson-versions.service';
import { LessonVersionsController } from './lesson-versions.controller';
import { CourseSnapshotsService } from './course-snapshots.service';
import { CourseSnapshotsController } from './course-snapshots.controller';
import { CourseCopyService } from './course-copy.service';

@Module({
  imports: [CaslModule, UsersModule],
  controllers: [CoursesController, ModulesController, LessonsController, LessonBlocksController, LessonVersionsController, CourseSnapshotsController],
  providers: [CoursesService, StudioService, LessonVersionsService, CourseSnapshotsService, CourseCopyService],
  exports: [CoursesService, LessonVersionsService, CourseSnapshotsService],
})
export class CoursesModule {}
