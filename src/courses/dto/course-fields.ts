import { CourseCategory, Difficulty } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsInt, IsOptional, IsString, Max, Min, MinLength, ValidateIf } from 'class-validator';

// Catalogue facts shared by create and update (see Course in schema.prisma).
export class CourseFieldsDto {
  @IsOptional()
  @IsEnum(CourseCategory)
  category?: CourseCategory;

  @IsOptional()
  @IsEnum(Difficulty)
  difficulty?: Difficulty;

  // null = certificates never expire
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(120)
  certificateValidMonths?: number | null;

  // null = the course never repeats
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(120)
  repeatEveryMonths?: number | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsIn(['de', 'en'], { each: true })
  languages?: ('de' | 'en')[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  topicTags?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  learningOutcomes?: string[];
}
