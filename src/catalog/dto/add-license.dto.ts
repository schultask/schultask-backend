import { IsUUID } from 'class-validator';

export class AddLicenseDto {
  @IsUUID()
  courseId!: string;
}
