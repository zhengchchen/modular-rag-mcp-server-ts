/**
 * 课 8 补丁 · 文档详情抽屉（数据浏览器 + Query 追踪页**共用**）
 *
 * 从 `DataBrowserPage` 里抽出来的：两个页面都要「点一条 → 右侧看这篇文档的全部 chunk + 图片」。
 * 数据来自 `GET /api/documents/:docId?collection=`（`DocumentManager.getDocumentDetail`）。
 *
 * `highlightChunkId` 是给 Query 追踪页用的：命中的是某**一块**而不是整篇文档，
 * 抽屉里要能一眼认出是哪一块（卡片左边框高亮 + 自动滚到那一块）。
 * 数据浏览器不传这个参数 → 行为和以前完全一样。
 */
import { Card, Descriptions, Drawer, Empty, Typography } from 'antd';
import type { ReactElement } from 'react';
import { useEffect, useRef } from 'react';

import type { DocumentDetail } from '../types';

interface DocumentDetailDrawerProps {
  readonly detail: DocumentDetail | null;
  /** 要突出显示（并滚动到）的 chunk；不传 = 不做高亮 */
  readonly highlightChunkId?: string | undefined;
  readonly onClose: () => void;
}

export function DocumentDetailDrawer({
  detail,
  highlightChunkId,
  onClose,
}: DocumentDetailDrawerProps): ReactElement {
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // 抽屉内容渲染完再滚：用 data-chunk-id 找那一块（chunk_id 只含 `_` 与 hex，放进属性选择器是安全的）
  useEffect(() => {
    if (detail === null || highlightChunkId === undefined) {
      return;
    }
    const target = bodyRef.current?.querySelector(`[data-chunk-id="${highlightChunkId}"]`);
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [detail, highlightChunkId]);

  return (
    <Drawer
      width={760}
      open={detail !== null}
      onClose={onClose}
      title={detail?.info.file_path ?? ''}
    >
      <div ref={bodyRef}>
        {detail === null ? null : (
          <>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="doc_id">{detail.info.doc_id}</Descriptions.Item>
              <Descriptions.Item label="集合">{detail.info.collection}</Descriptions.Item>
              <Descriptions.Item label="chunk 数">{detail.chunks.length}</Descriptions.Item>
              <Descriptions.Item label="图片数">{detail.images.length}</Descriptions.Item>
            </Descriptions>

            <Typography.Title level={5} className="section-card">
              Chunk 明细
            </Typography.Title>
            {detail.chunks.length === 0 ? (
              <Empty description="没有可显示的 chunk（BM25 名册里没有它）" />
            ) : (
              detail.chunks.map((chunk, index) => {
                const highlighted = chunk.chunk_id === highlightChunkId;
                return (
                  <Card
                    key={chunk.chunk_id}
                    data-chunk-id={chunk.chunk_id}
                    size="small"
                    className={highlighted ? 'section-card chunk-highlight' : 'section-card'}
                    title={`#${index + 1} · ${chunk.chunk_id}${highlighted ? ' · 本次命中' : ''}`}
                  >
                    <Typography.Paragraph ellipsis={{ rows: 6, expandable: true, symbol: '展开' }}>
                      {chunk.text}
                    </Typography.Paragraph>
                    <pre className="meta-json">{JSON.stringify(chunk.metadata, null, 2)}</pre>
                  </Card>
                );
              })
            )}

            {detail.images.length === 0 ? null : (
              <>
                <Typography.Title level={5} className="section-card">
                  关联图片
                </Typography.Title>
                {detail.images.map((image) => (
                  <div key={image.image_id} className="meta-json">
                    {image.image_id} → {image.file_path}
                    {image.page_num === null ? '' : `（第 ${image.page_num + 1} 页）`}
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
