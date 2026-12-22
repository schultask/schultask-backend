import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { CoursesModule } from '../courses/courses.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { RollupService } from './rollup.service';
import { AdminController } from './admin.controller';
import { AdminSummaryService } from './admin-summary.service';
import { OverviewService } from './overview.service';
import { RemindersService } from './reminders.service';
import { ReportsService } from './reports.service';
import { MailModule } from '../mail/mail.module';
import { CompanyModule } from '../company/company.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [CaslModule, CoursesModule, MailModule, NotificationsModule, CompanyModule],
  controllers: [AnalyticsController, AdminController],
  providers: [AnalyticsService, RollupService, OverviewService, AdminSummaryService, RemindersService, ReportsService],
})
export class AnalyticsModule {}
