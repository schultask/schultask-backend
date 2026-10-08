import { ArrayMaxSize, IsArray, IsISO8601, IsInt, IsOptional, IsString, IsUUID, Max, Min, ValidateIf } from 'class-validator';

// Targets are people and/or whole teams; at least one of the two is needed
// (checked in the service, where it can say so clearly).
export class CreateAssignmentDto {
  @IsUUID()
  courseId!: string;

  @IsOptional()
  @IsISO8601()
  dueDate?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  userIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  teamIds?: string[];

  // Days before the due date to remind; null = no reminder.
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(30)
  remindDaysBefore?: number | null;
}
