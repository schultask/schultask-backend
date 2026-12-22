import { IsEmail } from 'class-validator';

export class ShareCertificateDto {
  @IsEmail()
  managerEmail!: string;
}
