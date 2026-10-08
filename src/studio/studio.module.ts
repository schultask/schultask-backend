import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { CoursesModule } from '../courses/courses.module';
import { AssignmentsModule } from '../assignments/assignments.module';
import { StudioController } from './studio.controller';
import { PublishService } from './publish.service';

@Module({
  imports: [CaslModule, CoursesModule, AssignmentsModule],
  controllers: [StudioController],
  providers: [PublishService],
})
export class StudioModule {}
