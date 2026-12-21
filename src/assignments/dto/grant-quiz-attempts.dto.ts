import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class GrantQuizAttemptsDto {
  @IsUUID()
  blockId!: string;

  @IsInt()
  @Min(1)
  @Max(10)
  extraAttempts!: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
