import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

class GuardrailsDto {
  @IsOptional() @IsBoolean() personalData?: boolean;
  @IsOptional() @IsBoolean() injection?: boolean;
  @IsOptional() @IsBoolean() unknownLinks?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(5) maxSearches?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3) maxPageReads?: number;

  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MinLength(2, { each: true }) @MaxLength(60, { each: true })
  blockedTerms?: string[];

  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MinLength(3, { each: true }) @MaxLength(100, { each: true })
  blockedDomains?: string[];
}

class AiDto {
  @IsOptional()
  @IsBoolean()
  draftingEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  uploadedDocumentsAllowed?: boolean;

  @IsOptional()
  @IsBoolean()
  webSearchEnabled?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => GuardrailsDto)
  guardrails?: GuardrailsDto;
}

class ImageSearchDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

class LeaderboardDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(['full_names', 'initials_only', 'opt_in'])
  policy?: 'full_names' | 'initials_only' | 'opt_in';
}

export class UpdatePrivacyDto {
  @IsOptional()
  @IsInt()
  @Min(6)
  @Max(120)
  retentionMonths?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => AiDto)
  ai?: AiDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => ImageSearchDto)
  imageSearch?: ImageSearchDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => LeaderboardDto)
  leaderboard?: LeaderboardDto;

  @IsOptional()
  @IsBoolean()
  publicCertificateVerification?: boolean;

  // Managers see results of named people (default off: totals only).
  @IsOptional()
  @IsBoolean()
  namedResultsForManagers?: boolean;
}
