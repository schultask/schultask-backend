import { IsString, MinLength } from 'class-validator';

export class DeleteCompanyDto {
  @IsString()
  @MinLength(1)
  confirmName!: string;

  @IsString()
  @MinLength(1)
  password!: string;
}
