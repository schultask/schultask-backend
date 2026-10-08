import { Equals } from 'class-validator';

export class UpdateOnboardingDto {
  @Equals(true)
  skipped!: true;
}
