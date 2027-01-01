/**
 * 手写最小 PDF 工厂（课 3 C3 的测试夹具）
 *
 * 为什么不往仓库里放二进制 PDF：夹具要能「改一个字就变一个场景」
 * （纯文本页 / 带图片页 / 多页 / 落盘成文件测 load），手写生成器一行参数就能做到，
 * 而且 diff 里能看到内容。
 *
 * 只用 ASCII 文本：PDF 里中文需要嵌入 CID 字体（几十 KB 的二进制），
 * 与 C3 的验收点（能解析出文本 + 能抽出图片）无关 —— 中文留在 Markdown 夹具里测。
 *
 * PDF 结构（够 pdfjs 认就行，共 5+N 个对象）：
 *   1 Catalog → 2 Pages → 每页 Page + Content 流
 *   3 字体 Helvetica（Type1 标准 14 字体，不用嵌入）
 *   图片：Image XObject（RGB 原始位图 + FlateDecode 压缩），由内容流的 `/Im0 Do` 画出来
 *   —— pdfjs 的图片抽取走「页面操作符」，所以图片**必须真的被画在页面上**。
 */
import { deflateSync } from 'node:zlib';

export interface PdfImageSpec {
  /** 位图宽高（像素）；一起决定图片原始字节数 = w * h * 3 */
  width: number;
  height: number;
  /** 纯色 RGB（0-255） */
  rgb: [number, number, number];
}

export interface PdfPageSpec {
  /** 该页文本（`\n` 会拆成多行） */
  text?: string;
  /** 该页要画出来的图片（每页最多一张，够用） */
  image?: PdfImageSpec;
}

function escapePdfText(text: string): string {
  // 只转义 PDF 字符串字面量里的三个特殊字符：\ ( )
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/** 文本绘制操作符：`(第一行) Tj T* (第二行) Tj T*` */
function textOperators(text: string, y = 700): string {
  const lines = text.split('\n').map(escapePdfText);
  const body = lines.map((line) => `(${line}) Tj T*`).join('\n');
  return `BT\n/F1 12 Tf\n72 ${y} Td\n16 TL\n${body}\nET`;
}

/** 纯色位图的原始 RGB 字节（没压缩），压完交给 FlateDecode */
function rawRgbBytes(image: PdfImageSpec): Buffer {
  const pixel = Buffer.from(image.rgb);
  const buffer = Buffer.alloc(image.width * image.height * 3);
  for (let i = 0; i < image.width * image.height; i += 1) {
    pixel.copy(buffer, i * 3);
  }
  return buffer;
}

export function buildPdf(pages: PdfPageSpec[]): Buffer {
  const CATALOG = 1;
  const PAGES = 2;
  const FONT = 3;

  // 先分配对象号：每页 = Page + Content (+ Image)
  let nextId = 4;
  const layouts = pages.map((page) => {
    const pageId = nextId;
    const contentId = nextId + 1;
    const imageId = page.image !== undefined ? nextId + 2 : null;
    nextId += page.image !== undefined ? 3 : 2;
    return { page, pageId, contentId, imageId };
  });

  const bodies = new Map<number, Buffer>();
  bodies.set(CATALOG, Buffer.from(`<< /Type /Catalog /Pages ${PAGES} 0 R >>`, 'latin1'));
  bodies.set(
    PAGES,
    Buffer.from(
      `<< /Type /Pages /Kids [${layouts.map((l) => `${l.pageId} 0 R`).join(' ')}] /Count ${pages.length} >>`,
      'latin1',
    ),
  );
  bodies.set(FONT, Buffer.from(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`, 'latin1'));

  for (const layout of layouts) {
    const { page, pageId, contentId, imageId } = layout;
    const xobject =
      imageId !== null ? ` /XObject << /Im0 ${imageId} 0 R >>` : '';
    bodies.set(
      pageId,
      Buffer.from(
        `<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 612 792]` +
          ` /Resources << /Font << /F1 ${FONT} 0 R >>${xobject} >>` +
          ` /Contents ${contentId} 0 R >>`,
        'latin1',
      ),
    );

    const ops: string[] = [];
    if (page.text !== undefined) ops.push(textOperators(page.text));
    if (imageId !== null) ops.push('q\n100 0 0 100 72 520 cm\n/Im0 Do\nQ');
    const stream = Buffer.from(`\n${ops.join('\n')}\n`, 'latin1');
    bodies.set(
      contentId,
      Buffer.concat([
        Buffer.from(`<< /Length ${stream.length} >>\nstream`, 'latin1'),
        stream,
        Buffer.from('endstream', 'latin1'),
      ]),
    );

    if (imageId !== null && page.image !== undefined) {
      const compressed = deflateSync(rawRgbBytes(page.image));
      bodies.set(
        imageId,
        Buffer.concat([
          // 注意：`stream` 关键字后面**必须**跟一个 EOL，否则 pdfjs 会把流当成
          // 普通字典（报 "XObject should be a stream"）—— 实测踩过
          Buffer.from(
            `<< /Type /XObject /Subtype /Image /Width ${page.image.width}` +
              ` /Height ${page.image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8` +
              ` /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
            'latin1',
          ),
          compressed,
          Buffer.from('\nendstream', 'latin1'),
        ]),
      );
    }
  }

  // 组装：header + 每个对象 + xref + trailer
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];

  for (let id = 1; id < nextId; id += 1) {
    const body = bodies.get(id);
    if (body === undefined) {
      throw new Error(`buildPdf: 对象 ${id} 缺失`);
    }
    const head = Buffer.from(`${id} 0 obj\n`, 'latin1');
    const tail = Buffer.from('\nendobj\n', 'latin1');
    offsets[id] = offset;
    chunks.push(head, body, tail);
    offset += head.length + body.length + tail.length;
  }

  const xrefOffset = offset;
  const size = nextId; // 对象数（含 0 号空闲项）
  const xrefLines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let id = 1; id < size; id += 1) {
    xrefLines.push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(`trailer\n<< /Size ${size} /Root ${CATALOG} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  chunks.push(Buffer.from(xrefLines.join(''), 'latin1'));

  return Buffer.concat(chunks);
}

/** 常用夹具：单页纯文本 */
export function simplePdf(text: string): Buffer {
  return buildPdf([{ text }]);
}

/** 常用夹具：一页文本 + 一张 2x2 红色图（画在文本下面） */
export function pdfWithImage(text: string): Buffer {
  return buildPdf([{ text, image: { width: 2, height: 2, rgb: [255, 0, 0] } }]);
}
