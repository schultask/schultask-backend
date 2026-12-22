import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ContactRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;

  @IsEmail()
  @MaxLength(200)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  company!: string;

  @IsOptional()
  @IsIn(['20-50', '50-250', '250+'])
  teamSize?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;

  // Language of the page the visitor wrote from; the confirmation email follows it.
  @IsIn(['en', 'de'])
  locale!: 'en' | 'de';

  // Honeypot: hidden in the form, so only bots fill it.
  @IsOptional()
  @IsString()
  website?: string;
}
