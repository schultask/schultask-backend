import { IsString, MaxLength } from 'class-validator';

export class PasswordCheckDto {
  @IsString()
  @MaxLength(256)
  password!: string;
}
