import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { COMPANY_DATA_QUEUE } from './company-data.constants';
import { CompanyDataService } from './company-data.service';

@Processor(COMPANY_DATA_QUEUE)
export class CompanyDataProcessor extends WorkerHost {
  constructor(private readonly data: CompanyDataService) {
    super();
  }

  async process(job: Job<{ orgId: string; userId?: string }>) {
    if (job.name === 'purge') return this.data.purge(job.data.orgId);
    return this.data.buildExport(job.data.orgId, job.data.userId!);
  }
}
