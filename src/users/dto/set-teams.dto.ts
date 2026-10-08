import { ArrayMaxSize, IsArray, IsString } from 'class-validator';

export class SetTeamsDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  teamIds!: string[];
}
