import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min, ValidateNested } from 'class-validator';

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
