import { join } from 'path';

// pdfkit's built-in Helvetica cannot write letters such as ş, ł or ı, so every PDF embeds Noto Sans (licence in fonts/OFL.txt).
export const PDF_FONT = join(__dirname, 'fonts', 'NotoSans-Regular.ttf');
export const PDF_FONT_BOLD = join(__dirname, 'fonts', 'NotoSans-Bold.ttf');
