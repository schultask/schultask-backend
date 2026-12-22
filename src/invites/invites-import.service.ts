import { Injectable } from '@nestjs/common';
import { isEmail } from 'class-validator';
import { apiError } from '../common/api-error';
import { PrismaService } from '../prisma/prisma.service';
import { parseCsv } from './csv';
import { InvitesService } from './invites.service';

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 500;

type Problem = { line: number; email: string | null; reason: string };

// Columns: email (required), name, role (manager or learner, default learner),
// team (name of an existing team). Good rows become invites; bad rows are
// reported with their line number and nothing else is stopped by them.
@Injectable()
export class InvitesImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invites: InvitesService,
  ) {}

  async import(orgId: string, inviterId: string, file: Express.Multer.File) {
    if (file.size > MAX_IMPORT_BYTES) throw apiError(413, 'upload_too_large', 'Too large. Maximum is 2 MB.');
    if (!file.originalname.toLowerCase().endsWith('.csv')) throw apiError(415, 'unsupported_file', 'Use a CSV file.');

    const [header, ...rows] = parseCsv(file.buffer.toString('utf8'));
    const col = (name: string) => header?.cells.findIndex((c) => c.toLowerCase() === name) ?? -1;
    const [emailCol, nameCol, roleCol, teamCol] = ['email', 'name', 'role', 'team'].map(col);
    if (emailCol < 0) throw apiError(422, 'missing_email_column', 'The first line must have an "email" column.');
    if (rows.length === 0) throw apiError(422, 'empty_file', 'The file has no rows.');
    if (rows.length > MAX_ROWS) throw apiError(422, 'too_many_rows', `Too many rows. Maximum is ${MAX_ROWS}.`);

    const teams = await this.prisma.team.findMany({ where: { orgId }, select: { id: true, name: true } });
    const teamByName = new Map(teams.map((t) => [t.name.toLowerCase(), t.id]));

    const invalid: Problem[] = [];
    const valid: { line: number; email: string; name?: string; role: 'manager' | 'learner'; teamId?: string }[] = [];
    const seen = new Set<string>();
    for (const { line, cells } of rows) {
      const email = (cells[emailCol] ?? '').toLowerCase();
      const problem = (reason: string) => invalid.push({ line, email: email || null, reason });
      const role = ((roleCol >= 0 && cells[roleCol]) || 'learner').toLowerCase();
      const team = teamCol >= 0 ? cells[teamCol] : '';
      if (!isEmail(email)) problem('Not a valid email address.');
      else if (seen.has(email)) problem('Same email appears earlier in the file.');
      else if (role !== 'manager' && role !== 'learner') problem('Role must be manager or learner.');
      else if (team && !teamByName.has(team.toLowerCase())) problem(`Team "${team}" does not exist.`);
      else {
        seen.add(email);
        valid.push({ line, email, name: (nameCol >= 0 && cells[nameCol]) || undefined, role, teamId: team ? teamByName.get(team.toLowerCase()) : undefined });
      }
    }

    const { sent, skipped } = valid.length ? await this.invites.create(orgId, inviterId, { invites: valid.map(({ line: _l, ...v }) => v) }) : { sent: 0, skipped: [] };
    const lineOf = new Map(valid.map((v) => [v.email, v.line]));
    return {
      imported: sent,
      skipped: skipped.map((s) => ({ line: lineOf.get(s.email) ?? 0, email: s.email, reason: 'Already has an account.' })),
      invalid: invalid.sort((a, b) => a.line - b.line),
    };
  }
}
