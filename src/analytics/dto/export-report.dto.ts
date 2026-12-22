import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';

export class ExportReportDto {
  @IsIn(['completion_by_person', 'completion_by_course', 'certificate_register'])
  type!: 'completion_by_person' | 'completion_by_course' | 'certificate_register';

  @IsIn(['last_30_days', 'last_90_days', 'last_12_months', 'all_time'])
  period!: 'last_30_days' | 'last_90_days' | 'last_12_months' | 'all_time';

  @IsIn(['csv', 'xlsx'])
  format!: 'csv' | 'xlsx';

  // Default true. false puts real names and emails in the file: admin only, and logged.
  @IsBoolean()
  pseudonymise!: boolean;

  @IsOptional()
  @IsUUID()
  teamId?: string;

  @IsOptional()
  @IsUUID()
  courseId?: string;
}
