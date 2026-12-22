import { IsString, MaxLength } from 'class-validator';

export class PutNoteDto {
  @IsString()
  @MaxLength(10000)
  body!: string;
}
