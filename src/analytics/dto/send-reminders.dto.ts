import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, ValidateIf } from 'class-validator';

export class SendRemindersDto {
  @IsIn(['all_overdue', 'people'])
  scope!: 'all_overdue' | 'people';

  @ValidateIf((o: SendRemindersDto) => o.scope === 'people')
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  userIds?: string[];

  @IsOptional()
  @IsUUID()
  courseId?: string;
}
