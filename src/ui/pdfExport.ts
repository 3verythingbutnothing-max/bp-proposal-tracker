/**
 * Analytics → PDF. Lays the current analytics view out at a fixed desktop width, captures each
 * section (KPI strip, chart rows, panels) as an image, and paginates them onto landscape Letter
 * pages with a header (title, period, filters, timestamp), the demonstration disclaimer and page
 * numbers. Sections are never split unless one is taller than a whole page.
 *
 * The libraries are loaded on demand, so they add nothing to the initial page load.
 */

const CAPTURE_WIDTH = 1200; // CSS px the view is laid out at while capturing
const PAGE = { w: 792, h: 612 }; // US Letter landscape, points
const MARGIN = 30;
const HEADER_H = 54;
const FOOTER_H = 22;
const GAP = 10;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface PdfOptions {
  root: HTMLElement;
  title: string;
  subtitle: string;
  filename: string;
  logoUrl?: string;
}

async function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function exportAnalyticsPdf({ root, title, subtitle, filename, logoUrl }: PdfOptions): Promise<void> {
  const [{ jsPDF }, htmlToImage] = await Promise.all([import('jspdf'), import('html-to-image')]);

  document.body.classList.add('pdf-capture');
  const prevWidth = root.style.width;
  root.style.width = `${CAPTURE_WIDTH}px`;
  try {
    // Let charts re-measure at the capture width (they listen with ResizeObserver).
    await wait(400);

    const container = (root.querySelector(':scope > .stack-xl') as HTMLElement | null) ?? root;
    const blocks = Array.from(container.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !el.hasAttribute('data-pdf-skip') && el.offsetHeight > 0,
    );
    if (!blocks.length) throw new Error('Nothing to export');

    const fontEmbedCSS = await htmlToImage.getFontEmbedCSS(root);
    const capture = (el: HTMLElement) =>
      htmlToImage.toCanvas(el, {
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        fontEmbedCSS,
        width: el.offsetWidth,
        height: el.offsetHeight,
      });
    // Safari sometimes paints the first foreignObject capture before fonts decode: warm up once.
    await capture(blocks[0]).catch(() => undefined);

    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter', compress: true });
    const logo = logoUrl ? await loadImage(logoUrl) : null;
    const contentTop = MARGIN + HEADER_H;
    const contentBottom = PAGE.h - MARGIN - FOOTER_H;
    const contentW = PAGE.w - MARGIN * 2;
    const pageContentH = contentBottom - contentTop;
    const generated = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

    const drawHeader = () => {
      if (logo) doc.addImage(logo, 'PNG', MARGIN, MARGIN, 26, 26);
      const tx = MARGIN + (logo ? 36 : 0);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(15);
      doc.setTextColor(21, 23, 27);
      doc.text(`B&P Proposal Tracker  |  ${title}`, tx, MARGIN + 11);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(93, 102, 114);
      doc.text(doc.splitTextToSize(subtitle, contentW - 180) as string[], tx, MARGIN + 25);
      doc.text(`Generated ${generated}`, PAGE.w - MARGIN, MARGIN + 11, { align: 'right' });
      doc.setDrawColor(211, 17, 43);
      doc.setLineWidth(1.5);
      doc.line(MARGIN, MARGIN + HEADER_H - 12, PAGE.w - MARGIN, MARGIN + HEADER_H - 12);
    };

    let y = contentTop;
    drawHeader();
    const newPage = () => {
      doc.addPage('letter', 'landscape');
      drawHeader();
      y = contentTop;
    };

    for (const block of blocks) {
      const canvas = await capture(block);
      const scale = contentW / block.offsetWidth; // pt per CSS px
      const hPt = block.offsetHeight * scale;

      if (hPt <= pageContentH) {
        if (y + hPt > contentBottom && y > contentTop) newPage();
        doc.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', MARGIN, y, contentW, hPt);
        y += hPt + GAP;
        continue;
      }

      // Taller than a page (e.g. a long proposal history): slice it across pages.
      if (y > contentTop) newPage();
      const pxPerPt = canvas.width / contentW;
      const slicePx = Math.floor(pageContentH * pxPerPt);
      for (let sy = 0; sy < canvas.height; sy += slicePx) {
        const h = Math.min(slicePx, canvas.height - sy);
        const part = document.createElement('canvas');
        part.width = canvas.width;
        part.height = h;
        part.getContext('2d')!.drawImage(canvas, 0, sy, canvas.width, h, 0, 0, canvas.width, h);
        if (sy > 0) newPage();
        doc.addImage(part.toDataURL('image/jpeg', 0.92), 'JPEG', MARGIN, y, contentW, h / pxPerPt);
        y += h / pxPerPt + GAP;
      }
    }

    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(93, 102, 114);
      doc.text('DEMONSTRATION ONLY - SYNTHETIC SAMPLE DATA. Not an officially deployed Leonardo DRS system. All records are fictional.', MARGIN, PAGE.h - MARGIN + 4);
      doc.text(`Page ${i} of ${pages}`, PAGE.w - MARGIN, PAGE.h - MARGIN + 4, { align: 'right' });
    }

    doc.save(filename);
  } finally {
    root.style.width = prevWidth;
    document.body.classList.remove('pdf-capture');
  }
}
