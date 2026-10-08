import { Type } from 'class-transformer';
import { IsIn, IsOptional, IsUUID } from 'class-validator';

export class OverviewQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsIn([7, 30, 90, 365])
  days?: 7 | 30 | 90 | 365;

  @IsOptional()
  @IsUUID()
  teamId?: string;

  @IsOptional()
  @IsUUID()
  courseId?: string;
}
