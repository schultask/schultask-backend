import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { SeatRequestDto } from './dto/seat-request.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// Billing is for the person who signed the company up. Anyone else gets the
// same 404 as a page that does not exist.
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
  ) {}

  private async ownedOrg(userId: string, orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (org.ownerId !== userId) throw new NotFoundException('Not Found');
    return org;
  }

  private invoiceStatus(inv: { status: 'open' | 'paid'; dueOn: Date }) {
    if (inv.status === 'paid') return { status: 'paid' as const, daysOverdue: null };
    const today = new Date(isoDay(new Date()));
    if (inv.dueOn >= today) return { status: 'open' as const, daysOverdue: null };
    return { status: 'overdue' as const, daysOverdue: Math.floor((today.getTime() - inv.dueOn.getTime()) / DAY_MS) };
  }

  async get(userId: string, orgId: string) {
    const org = await this.ownedOrg(userId, orgId);
    const api = this.config.get<string>('API_PUBLIC_URL', 'http://localhost:3001');
    const [seatsUsed, addons, invoices] = await Promise.all([
      this.prisma.user.count({ where: { orgId, deletedAt: null, deactivatedAt: null } }),
      this.prisma.addon.findMany({ where: { orgId }, orderBy: { requestedAt: 'desc' } }),
      this.prisma.invoice.findMany({ where: { orgId }, orderBy: { issuedOn: 'desc' } }),
    ]);
    return {
      plan: {
        name: org.planName === 'Business' ? ('Business' as const) : ('Team' as const),
        seats: org.seatLimit ?? seatsUsed, // no limit is enforced: show what is in use
        seatsUsed,
        billing: org.billingInterval === 'monthly' ? ('monthly' as const) : ('yearly' as const),
        renewsOn: isoDay(org.renewsOn),
        priceCents: org.planPriceCents,
        currency: 'EUR' as const,
      },
      addons: addons.map((a) => ({
        id: a.id,
        courseId: a.courseId,
        courseTitle: a.courseTitle,
        status: a.status,
        requestedAt: a.requestedAt.toISOString(),
        activatedAt: a.activatedAt?.toISOString() ?? null,
      })),
      invoices: invoices.map((i) => ({
        id: i.id,
        issuedOn: isoDay(i.issuedOn),
        amountCents: i.amountCents,
        currency: 'EUR' as const,
        ...this.invoiceStatus(i),
        pdfUrl: `${api}/invoices/${i.id}/pdf`,
      })),
    };
  }

  // Stored and forwarded to us; we confirm by email. Nothing is charged.
  async requestSeats(userId: string, orgId: string, dto: SeatRequestDto) {
    const org = await this.ownedOrg(userId, orgId);
    await this.prisma.seatRequest.create({ data: { orgId, requestedBy: userId, seats: dto.seats, note: dto.note } });
    const support = this.config.get<string>('SUPPORT_EMAIL');
    const text = `${org.name} asks for ${dto.seats} more seats (now ${org.seatLimit ?? 'no limit set'}).${dto.note ? `\n\nNote: ${dto.note}` : ''}`;
    if (support) await this.mail.send({ to: support, subject: `Seat request: ${org.name}`, text });
    else this.logger.warn(`SUPPORT_EMAIL is not set. Seat request: ${text}`);
    return { status: 'requested' as const, confirmationWithin: '1_working_day' as const };
  }

  async invoiceForPdf(userId: string, orgId: string, id: string) {
    const org = await this.ownedOrg(userId, orgId);
    const invoice = await this.prisma.invoice.findFirst({ where: { id, orgId } });
    if (!invoice) throw new NotFoundException('Not Found');
    return { org, invoice, ...this.invoiceStatus(invoice) };
  }
}
