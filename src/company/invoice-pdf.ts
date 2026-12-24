import PDFDocument from 'pdfkit';
import { PDF_FONT, PDF_FONT_BOLD } from '../common/pdf-fonts';

type PdfInvoice = {
  id: string;
  companyName: string;
  issuedOn: string;
  dueOn: string;
  amountCents: number;
  status: string;
  plan: string;
  interval: string;
};

// A plain A4 invoice from stored values. Tax lines are not generated here:
// invoices are issued by us and this is a copy of the amount we set.
export function renderInvoicePdf(inv: PdfInvoice) {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Invoice ${inv.id}` } });
  doc.font(PDF_FONT_BOLD).fontSize(22).text('Invoice', { align: 'left' });
  doc.moveDown(0.3).font(PDF_FONT).fontSize(11).fillColor('#555555').text(inv.id);
  doc.moveDown(2).fillColor('#111111').font(PDF_FONT_BOLD).text('Billed to');
  doc.font(PDF_FONT).text(inv.companyName);
  doc.moveDown(1.5);
  const row = (label: string, value: string) => {
    doc.font(PDF_FONT).fillColor('#555555').text(label, 56, doc.y, { continued: true, width: 160 });
    doc.fillColor('#111111').text(value);
  };
  row('Issued on', inv.issuedOn);
  row('Due on', inv.dueOn);
  row('Plan', `${inv.plan} (${inv.interval})`);
  row('Status', inv.status);
  doc.moveDown(2).font(PDF_FONT_BOLD).fontSize(16).text(`EUR ${(inv.amountCents / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })}`);
  doc.end();
  return doc;
}
