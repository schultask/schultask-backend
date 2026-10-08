import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, MinLength, ValidateNested } from 'class-validator';

export class NotificationPrefsDto {
  @IsOptional()
  @IsBoolean()
  assignmentEmails?: boolean;

  @IsOptional()
  @IsBoolean()
  reminders?: boolean;

  @IsOptional()
  @IsBoolean()
  weeklySummary?: boolean;
}

export class UpdateMeDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsIn(['de', 'en'])
  language?: 'de' | 'en';

  @IsOptional()
  @IsBoolean()
  leaderboardOptIn?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationPrefsDto)
  notifications?: NotificationPrefsDto;
}
