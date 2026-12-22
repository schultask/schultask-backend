import { IsString, Matches, MaxLength } from 'class-validator';

export class PickPictureDto {
  @IsString() @Matches(/^\d{1,12}$/) id!: string;
  @IsString() @MaxLength(64) moduleId!: string;
  @IsString() @MaxLength(64) lessonId!: string;
  @IsString() @MaxLength(64) blockId!: string;
}
