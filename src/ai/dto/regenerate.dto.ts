import { IsOptional, IsString, MaxLength } from 'class-validator';

// What the author wants changed, in their own words. Empty means "write it again".
export class RegenerateDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  instruction?: string;
}
