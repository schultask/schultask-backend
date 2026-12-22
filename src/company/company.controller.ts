import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CurrentUser, CurrentUserPayload } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbilityGuard } from '../casl/ability.guard';
import { CheckAbility } from '../casl/check-ability.decorator';
import { AuditService } from '../audit/audit.service';
import { BillingService } from './billing.service';
import { CompanyDataService } from './company-data.service';
import { DeleteCompanyDto } from './dto/delete-company.dto';
import { CompanyService } from './company.service';
import { SeatRequestDto } from './dto/seat-request.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { UpdatePrivacyDto } from './dto/update-privacy.dto';
import { renderInvoicePdf } from './invoice-pdf';

@Controller()
export class CompanyController {
  constructor(
    private readonly company: CompanyService,
    private readonly billing: BillingService,
    private readonly data: CompanyDataService,
    private readonly audit: AuditService,
  ) {}

  @Post('company/export')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('update', 'Company')
  requestExport(@CurrentUser() user: CurrentUserPayload) {
    return this.data.requestExport(user.orgId, user.id);
  }

  @Delete('company')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('update', 'Company')
  remove(@CurrentUser() user: CurrentUserPayload, @Body() dto: DeleteCompanyDto) {
    return this.data.requestDeletion(user.orgId, user.id, dto);
  }

  @Get('company')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('read', 'Company')
  get(@CurrentUser() user: CurrentUserPayload) {
    return this.company.get(user.orgId);
  }

  @Patch('company')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('update', 'Company')
  update(@CurrentUser() user: CurrentUserPayload, @Body() dto: UpdateCompanyDto) {
    return this.company.update(user.orgId, dto);
  }

  // The size cap here is only a safety net; the 1 MB rule (with its own
  // error code) is enforced in the service.
  @Post('company/logo')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('update', 'Company')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024 } }))
  uploadLogo(@CurrentUser() user: CurrentUserPayload, @UploadedFile() file: Express.Multer.File) {
    return this.company.setLogo(user.orgId, file);
  }

  // Public: the logo is shown in emails and on the public verify page. An
  // uploaded SVG could carry script, so it is sandboxed and never sniffed.
  @Get('company/logo/:orgId')
  async logo(@Param('orgId') orgId: string, @Res() res: Response) {
    const { stream, contentType } = await this.company.logoStream(orgId);
    res.type(contentType);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    stream.pipe(res);
  }

  @Get('company/privacy')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('read', 'Company')
  privacy(@CurrentUser() user: CurrentUserPayload) {
    return this.company.getPrivacy(user.orgId);
  }

  @Patch('company/privacy')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('update', 'Company')
  updatePrivacy(@CurrentUser() user: CurrentUserPayload, @Body() dto: UpdatePrivacyDto) {
    return this.company.updatePrivacy(user.orgId, dto);
  }

  // Public, no login: which providers process the data and where.
  @Get('subprocessors')
  subprocessors() {
    return this.company.subprocessors();
  }

  @Get('company/audit-log')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('update', 'Company')
  auditLog(@CurrentUser() user: CurrentUserPayload, @Query('page', new ParseIntPipe({ optional: true })) page?: number) {
    return this.audit.list(user.orgId, Math.max(page ?? 1, 1));
  }

  // What the AI chat's guardrails blocked, and for which person. Masked: no blocked personal data.
  @Get('company/ai-guardrail-log')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('read', 'Company')
  aiGuardrailLog(@CurrentUser() user: CurrentUserPayload) {
    return this.company.aiGuardrailLog(user.orgId);
  }

  @Get('company/ai-drafts-log')
  @UseGuards(JwtAuthGuard, AbilityGuard)
  @CheckAbility('read', 'Company')
  aiDraftsLog(@CurrentUser() user: CurrentUserPayload) {
    return this.company.aiDraftsLog(user.orgId);
  }

  @Get('billing')
  @UseGuards(JwtAuthGuard)
  getBilling(@CurrentUser() user: CurrentUserPayload) {
    return this.billing.get(user.id, user.orgId);
  }

  @Post('billing/seat-request')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard)
  seatRequest(@CurrentUser() user: CurrentUserPayload, @Body() dto: SeatRequestDto) {
    return this.billing.requestSeats(user.id, user.orgId, dto);
  }

  @Get('invoices/:id/pdf')
  @UseGuards(JwtAuthGuard)
  async invoicePdf(@CurrentUser() user: CurrentUserPayload, @Param('id') id: string, @Res() res: Response) {
    const { org, invoice, status } = await this.billing.invoiceForPdf(user.id, user.orgId, id);
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${invoice.id}.pdf"`);
    renderInvoicePdf({
      id: invoice.id,
      companyName: org.name,
      issuedOn: invoice.issuedOn.toISOString().slice(0, 10),
      dueOn: invoice.dueOn.toISOString().slice(0, 10),
      amountCents: invoice.amountCents,
      status,
      plan: org.planName,
      interval: org.billingInterval,
    }).pipe(res);
  }
}
