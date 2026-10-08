import { IsOptional, IsString, MinLength } from 'class-validator';
import { CourseFieldsDto } from './course-fields';

export class UpdateCourseDto extends CourseFieldsDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;
}
