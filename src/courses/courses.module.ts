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

@Module({
  imports: [CaslModule, UsersModule],
  controllers: [CoursesController, ModulesController, LessonsController, LessonBlocksController, LessonVersionsController],
  providers: [CoursesService, StudioService, LessonVersionsService],
  exports: [CoursesService, LessonVersionsService],
})
export class CoursesModule {}
