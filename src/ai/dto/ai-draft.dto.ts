import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class AiDraftDto {
  @IsString()
  @MaxLength(4000)
  brief!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  audience?: string;

  @IsInt()
  @Min(1)
  @Max(8)
  moduleCount!: number;

  // Stop after the outline, so the author can change it before any lesson is written.
  @IsOptional()
  @IsBoolean()
  reviewOutline?: boolean;

  @IsIn(['de', 'en'])
  language!: 'de' | 'en';

  @IsIn(['friendly', 'formal', 'neutral'])
  tone!: 'friendly' | 'formal' | 'neutral';

  @IsArray()
  @ArrayMaxSize(5)
  @IsUUID('all', { each: true })
  attachmentIds!: string[];
}
