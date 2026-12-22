import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class SeatRequestDto {
  @IsInt()
  @Min(1)
  @Max(10000)
  seats!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
