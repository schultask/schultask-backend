import PDFDocument from 'pdfkit';
import { PDF_FONT, PDF_FONT_BOLD } from '../common/pdf-fonts';

type PdfCertificate = {
  id: string;
  holderName: string;
  courseTitle: string;
  completedAt: string;
  validUntil: string | null;
  quizScorePct: number | null;
  issuedBy: { companyName: string; signerName: string; signerTitle: string };
  verifyUrl: string;
  status: string;
};

const COPY = {
  en: {
    document: 'Certificate',
    title: 'Certificate of completion',
    certifies: 'This certifies that',
    course: 'has completed the course',
    completed: 'Completed',
    quiz: (pct: number) => `Final quiz ${pct}%`,
    validUntil: 'Valid until',
    noExpiry: 'No expiry date',
    verify: 'Verify at',
    date: (iso: string) => iso,
  },
  de: {
    document: 'Zertifikat',
    title: 'Teilnahmebescheinigung',
    certifies: 'Hiermit wird bestätigt, dass',
    course: 'den folgenden Kurs abgeschlossen hat',
    completed: 'Abgeschlossen am',
    quiz: (pct: number) => `Abschlussquiz ${pct} %`,
    validUntil: 'Gültig bis',
    noExpiry: 'Ohne Ablaufdatum',
    verify: 'Prüfen unter',
    date: (iso: string) => iso.split('-').reverse().join('.'),
  },
};

// A4 landscape, built from the stored certificate values only.
export function renderCertificatePdf(cert: PdfCertificate, language: keyof typeof COPY) {
  const copy = COPY[language];
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 56, info: { Title: `${copy.document} ${cert.id}` } });
  const { width, height } = doc.page;
  const centre = { width: width - 112, align: 'center' as const };

  // A long company name, holder name or course title wraps, so each line starts no higher than where the last one ended.
  const below = (y: number) => Math.max(y, doc.y + 4);

  doc.rect(28, 28, width - 56, height - 56).lineWidth(1.5).strokeColor('#6d4aff').stroke();

  doc.fillColor('#6d4aff').font(PDF_FONT_BOLD).fontSize(12).text(cert.issuedBy.companyName.toUpperCase(), 56, 80, centre);
  doc.fillColor('#111111').font(PDF_FONT_BOLD).fontSize(34).text(copy.title, 56, below(120), centre);
  doc.fillColor('#555555').font(PDF_FONT).fontSize(14).text(copy.certifies, 56, below(190), centre);
  doc.fillColor('#111111').font(PDF_FONT_BOLD).fontSize(30).text(cert.holderName, 56, below(218), centre);
  doc.fillColor('#555555').font(PDF_FONT).fontSize(14).text(copy.course, 56, below(270), centre);
  doc.fillColor('#111111').font(PDF_FONT_BOLD).fontSize(22).text(cert.courseTitle, 56, below(298), centre);

  const facts = [`${copy.completed} ${copy.date(cert.completedAt)}`];
  if (cert.quizScorePct !== null) facts.push(copy.quiz(cert.quizScorePct));
  facts.push(cert.validUntil ? `${copy.validUntil} ${copy.date(cert.validUntil)}` : copy.noExpiry);
  doc.fillColor('#555555').font(PDF_FONT).fontSize(12).text(facts.join('   ·   '), 56, below(350), centre);

  doc.fillColor('#111111').font(PDF_FONT_BOLD).fontSize(12).text(cert.issuedBy.signerName, 56, 430, centre);
  doc.fillColor('#555555').font(PDF_FONT).fontSize(11).text(cert.issuedBy.signerTitle, 56, 447, centre);

  doc.fontSize(9).text(`${copy.document} ${cert.id} · ${copy.verify} ${cert.verifyUrl}`, 56, height - 74, centre);
  doc.end();
  return doc;
}
