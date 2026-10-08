import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsIn, IsOptional, IsString, MinLength, ValidateNested } from 'class-validator';

// 'admin' is deliberately not allowed — same reason as InviteUserDto.
export class InviteItemDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsIn(['manager', 'learner'])
  role!: 'manager' | 'learner';
}

export class CreateInvitesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => InviteItemDto)
  invites!: InviteItemDto[];
}
