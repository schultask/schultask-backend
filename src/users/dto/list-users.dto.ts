import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export class ListUsersDto {
  // Omitted = the original flat list ({ id, name, email, createdAt }[]).
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsUUID()
  teamId?: string;

  @IsOptional()
  @IsIn(['admin', 'manager', 'learner'])
  role?: 'admin' | 'manager' | 'learner';
}
