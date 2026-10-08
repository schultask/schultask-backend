import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CatalogQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(['data_protection', 'security', 'safety', 'ai_at_work', 'hr_and_law'])
  category?: 'data_protection' | 'security' | 'safety' | 'ai_at_work' | 'hr_and_law';

  @IsOptional()
  @IsIn(['de', 'en'])
  language?: 'de' | 'en';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  maxMinutes?: number;
}
