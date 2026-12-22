import { IsArray, IsBoolean, IsIn, IsISO8601, IsOptional, IsString, ArrayMaxSize } from 'class-validator';

// Every field is optional: the course builder publishes with no body.
export class PublishDto {
  @IsOptional()
  @IsIn(['everyone', 'teams'])
  visibility?: 'everyone' | 'teams';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  teamIds?: string[];

  @IsOptional()
  @IsBoolean()
  assignNow?: boolean;

  @IsOptional()
  @IsISO8601()
  dueDate?: string;
}
