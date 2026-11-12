import { IsIn, IsString, MinLength } from 'class-validator';

// The one event a client may report: the first open of a course. Lesson,
// quiz and course completion are recorded by the server itself (see
// AssignmentsService.completeLesson / submitQuiz), never from a client claim.
export class CreateEventDto {
  @IsIn(['course_started'])
  verb!: 'course_started';

  @IsString()
  @MinLength(1)
  objectId!: string;
}
