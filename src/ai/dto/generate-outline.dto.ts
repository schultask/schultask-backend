import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, MinLength, ValidateNested } from 'class-validator';

// A single draft lesson brief the author typed on the AI Generator page —
// both fields optional (the model picks a title/content if left blank), see
// GenerateOutlineSectionDto below.
export class GenerateOutlineLessonBriefDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  brief?: string;
}

// A single draft module brief. Mirrors the real Course -> Module -> Lesson
// hierarchy one level up, but this is never persisted as-is — it's just
// structured prompt input for one generation call (see OpenAiService.
// generateOutline and PROGRESS.md's "no table for things with no backing
// table yet" rule).
export class GenerateOutlineSectionDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  brief?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GenerateOutlineLessonBriefDto)
  lessons?: GenerateOutlineLessonBriefDto[];
}

// Generation always targets an existing course now (created first via
// POST /courses, same as the manual path) — the processor reads that
// course's own title, and `description` here is generation instructions
// (a plain prompt, or an AI-Authoring chat transcript), not a course field
// to persist. See AiOutlineProcessor.
//
// `sections`, when present, lets the author hand the AI a module-by-module
// (and lesson-by-lesson) outline of what they already know, instead of one
// undifferentiated prompt — additive and optional, so a request with no
// `sections` behaves exactly as before this field existed.
export class GenerateOutlineDto {
  @IsUUID()
  courseId!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => GenerateOutlineSectionDto)
  sections?: GenerateOutlineSectionDto[];
}
