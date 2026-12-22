import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { CoursesModule } from '../courses/courses.module';
import { ExportController } from './export.controller';
import { ExportService } from './export.service';

// StorageService isn't imported here — StorageModule is @Global(), so it's
// already available everywhere (see storage.module.ts).
@Module({
  imports: [CaslModule, CoursesModule],
  controllers: [ExportController],
  providers: [ExportService],
})
export class ExportModule {}
