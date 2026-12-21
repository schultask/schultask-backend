import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { extractText, getDocumentProxy } from 'unpdf';
import mammoth from 'mammoth';
import { PrismaService } from '../prisma/prisma.service';
import { apiError } from '../common/api-error';

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_CHARS = 200_000;

type Kind = 'pdf' | 'docx' | 'text';
const kindOf = (name: string): Kind | null => {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  return ext === 'txt' || ext === 'md' ? 'text' : null;
};

// Source material for an AI draft: the text is read out at upload and only
// that is kept (the file itself is not stored).
@Injectable()
export class AiAttachmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async add(user: { id: string; orgId: string }, file: Express.Multer.File) {
    if (file.size > MAX_ATTACHMENT_BYTES) throw apiError(413, 'upload_too_large', 'Too large. Maximum is 20 MB.');
    const kind = kindOf(file.originalname);
    if (!kind) throw apiError(415, 'unsupported_file', 'Use a PDF, DOCX, TXT or Markdown file.');

    const text = (await this.read(kind, file.buffer)).trim().slice(0, MAX_TEXT_CHARS);
    if (!text) throw apiError(422, 'unreadable_file', 'No text found in this file.');
    const row = await this.prisma.aiAttachment.create({ data: { orgId: user.orgId, userId: user.id, filename: file.originalname.slice(0, 200), text } });
    return { id: row.id };
  }

  // The documents a course is written from, newest last. Only the size is given, never the text.
  async listFor(orgId: string, courseId: string) {
    const rows = await this.prisma.aiAttachment.findMany({ where: { orgId, courseId }, orderBy: { createdAt: 'asc' }, select: { id: true, filename: true, text: true, createdAt: true } });
    return rows.map((r) => ({ id: r.id, filename: r.filename, characters: r.text.length, addedAt: r.createdAt.toISOString() }));
  }

  // Reads a file and keeps it as a source of the course, in one step.
  async addTo(user: { id: string; orgId: string }, courseId: string, file: Express.Multer.File) {
    const { id } = await this.add(user, file);
    await this.prisma.aiAttachment.update({ where: { id }, data: { courseId } });
    return { id };
  }

  async removeFrom(orgId: string, courseId: string, id: string) {
    const { count } = await this.prisma.aiAttachment.deleteMany({ where: { id, orgId, courseId } });
    if (count === 0) throw apiError(404, 'source_not_found', 'Source not found');
  }

  // A file a draft course uses stays with that course. This deletes the ones never used.
  @Cron('0 4 * * *')
  async deleteStale() {
    await this.prisma.aiAttachment.deleteMany({ where: { courseId: null, createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });
  }

  private async read(kind: Kind, buffer: Buffer): Promise<string> {
    try {
      if (kind === 'text') return buffer.toString('utf8');
      if (kind === 'docx') return (await mammoth.extractRawText({ buffer })).value;
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      return (await extractText(pdf, { mergePages: true })).text;
    } catch {
      throw apiError(422, 'unreadable_file', 'This file could not be read. It may be damaged or protected.');
    }
  }
}
