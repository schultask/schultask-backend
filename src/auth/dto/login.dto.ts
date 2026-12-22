import { IsBoolean, IsEmail, IsOptional, IsString, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(1)
  password!: string;

  // Omitted = long-lived session (the behaviour before this flag existed).
  @IsOptional()
  @IsBoolean()
  keepSignedIn?: boolean;
}
