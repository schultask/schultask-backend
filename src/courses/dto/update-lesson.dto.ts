import { IsInt, IsOptional, IsString, MinLength } from 'class-validator';
import { LessonFieldsDto } from './lesson-fields';

export class UpdateLessonDto extends LessonFieldsDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  title?: string;

  @IsOptional()
  @IsInt()
  sortOrder?: number;
}
