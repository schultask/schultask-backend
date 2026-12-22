import { IsIn, IsOptional, IsString, IsUUID, MinLength } from 'class-validator';

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsIn(['admin', 'manager', 'learner'])
  role?: 'admin' | 'manager' | 'learner';

  // A custom role (see GET /roles). Use either this or `role`.
  @IsOptional()
  @IsUUID()
  roleId?: string;
}
