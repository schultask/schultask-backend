import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, Max, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';

// '' clears the field (the form sends '' for a new org with no signer yet)
class SignerDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  title?: string;
}

class DefaultsDto {
  @IsOptional()
  @IsBoolean()
  remindersOn?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  quizPassMarkPct?: number;
}

export class UpdateCompanyDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsIn(['de', 'en'])
  defaultLanguage?: 'de' | 'en';

  @IsOptional()
  @IsString()
  timeZone?: string;

  // '' clears it
  @IsOptional()
  @ValidateIf((_, value) => value !== '')
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SignerDto)
  certificateSigner?: SignerDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => DefaultsDto)
  defaults?: DefaultsDto;
}
