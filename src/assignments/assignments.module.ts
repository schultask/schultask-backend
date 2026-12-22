import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { CertificatesModule } from '../certificates/certificates.module';
import { CompanyModule } from '../company/company.module';
import { CoursesModule } from '../courses/courses.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AssignmentsController } from './assignments.controller';
import { EnrollmentsController } from './enrollments.controller';
import { AssignmentsService } from './assignments.service';
import { CourseRepeatService } from './course-repeat.service';

@Module({
  imports: [CaslModule, CoursesModule, CertificatesModule, NotificationsModule, CompanyModule],
  controllers: [AssignmentsController, EnrollmentsController],
  providers: [AssignmentsService, CourseRepeatService],
  exports: [AssignmentsService],
})
export class AssignmentsModule {}
