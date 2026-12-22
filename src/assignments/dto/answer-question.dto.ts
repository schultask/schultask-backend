import { IsDefined, IsString, MinLength } from 'class-validator';

export class AnswerQuestionDto {
  @IsString()
  @MinLength(1)
  questionId!: string;

  // optionId ("single") or optionId[] ("multiple")
  @IsDefined()
  answer!: string | string[];
}
