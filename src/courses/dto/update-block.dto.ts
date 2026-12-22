import { LessonContentType } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString } from 'class-validator';

export class UpdateBlockDto {
  @IsOptional()
  @IsEnum(LessonContentType)
  type?: LessonContentType;

  @IsOptional()
  @IsString()
  contentUrl?: string;

  @IsOptional()
  contentJson?: unknown;

  @IsOptional()
  @IsInt()
  sortOrder?: number;
}
