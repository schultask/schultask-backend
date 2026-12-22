import { IsString, MinLength } from 'class-validator';

export class TokenDto {
  @IsString()
  @MinLength(1)
  token!: string;
}
