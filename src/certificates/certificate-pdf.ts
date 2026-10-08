import PDFDocument from 'pdfkit';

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

// A4 landscape, built from the stored certificate values only.
export function renderCertificatePdf(cert: PdfCertificate) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 56, info: { Title: `Certificate ${cert.id}` } });
  const { width, height } = doc.page;
  const centre = { width: width - 112, align: 'center' as const };

  doc.rect(28, 28, width - 56, height - 56).lineWidth(1.5).strokeColor('#6d4aff').stroke();

  doc.fillColor('#6d4aff').font('Helvetica-Bold').fontSize(12).text(cert.issuedBy.companyName.toUpperCase(), 56, 80, centre);
  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(34).text('Certificate of completion', 56, 120, centre);
  doc.fillColor('#555555').font('Helvetica').fontSize(14).text('This certifies that', 56, 190, centre);
  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(30).text(cert.holderName, 56, 218, centre);
  doc.fillColor('#555555').font('Helvetica').fontSize(14).text('has completed the course', 56, 270, centre);
  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(22).text(cert.courseTitle, 56, 298, centre);

  const facts = [`Completed ${cert.completedAt}`];
  if (cert.quizScorePct !== null) facts.push(`Final quiz ${cert.quizScorePct}%`);
  facts.push(cert.validUntil ? `Valid until ${cert.validUntil}` : 'No expiry date');
  doc.fillColor('#555555').font('Helvetica').fontSize(12).text(facts.join('   ·   '), 56, 350, centre);

  doc.fillColor('#111111').font('Helvetica-Bold').fontSize(12).text(cert.issuedBy.signerName, 56, 430, centre);
  doc.fillColor('#555555').font('Helvetica').fontSize(11).text(cert.issuedBy.signerTitle, 56, 447, centre);

  doc.fontSize(9).text(`Certificate ${cert.id} · Verify at ${cert.verifyUrl}`, 56, height - 74, centre);
  doc.end();
  return doc;
}
