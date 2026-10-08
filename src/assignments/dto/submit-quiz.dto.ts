import { IsObject } from 'class-validator';

export class SubmitQuizDto {
  // questionId -> chosen optionId ("single" questions) or optionId[] ("multiple")
  @IsObject()
  answers!: Record<string, string | string[]>;
}
