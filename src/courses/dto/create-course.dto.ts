import { IsOptional, IsString, MinLength } from 'class-validator';
import { CourseFieldsDto } from './course-fields';

export class CreateCourseDto extends CourseFieldsDto {
  @IsString()
  @MinLength(1)
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;
}
