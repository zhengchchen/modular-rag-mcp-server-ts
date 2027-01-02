/**
 * 页面 2 · 数据浏览器（DEV_SPEC 3.4.5 / G3）
 *
 * 文档列表（按集合筛选）→ 点「详情」看该文档的全部 chunk（正文 + metadata + 关联图片）。
 * 数据走 `DocumentManager`（`GET /api/documents` / `GET /api/documents/:docId`）。
 *
 * 已知限制：chunk 名册来自 BM25 postings（不改 VectorStore 契约），
 * 所以「正文没有一个可索引词」的 chunk 不会出现在这里 —— 同课 5 E5 的代价。
 */
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useState } from 'react';

import { api } from '../api';
import type { CollectionStats, DocumentDetail, DocumentInfo } from '../types';

export function DataBrowserPage(): ReactElement {
  const [collections, setCollections] = useState<CollectionStats[]>([]);
  const [collection, setCollection] = useState<string | undefined>(undefined);
  const [keyword, setKeyword] = useState('');
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [detail, setDetail] = useState<DocumentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(
    async (next?: string) => {
      setLoading(true);
      setError(null);
      try {
        setDocuments(await api.documents(next ?? collection));
      } catch (caught) {
        setError((caught as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [collection],
  );

  useEffect(() => {
    api.collections().then(setCollections).catch(() => setCollections([]));
    void reload(undefined);
    // 首次进入只拉一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = documents.filter((document) =>
    keyword.trim() === ''
      ? true
      : document.file_path.toLowerCase().includes(keyword.toLowerCase()),
  );

  return (
    <>
      <Card size="small" title="筛选" className="section-card">
        <Space wrap>
          <Select
            allowClear
            placeholder="全部集合"
            style={{ width: 220 }}
            value={collection}
            options={collections.map((item) => ({ value: item.collection, label: item.collection }))}
            onChange={(value) => {
              setCollection(value);
              void reload(value);
            }}
          />
          <Input.Search
            allowClear
            placeholder="按文件路径搜索"
            style={{ width: 320 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <Button onClick={() => void reload()} loading={loading}>
            刷新
          </Button>
        </Space>
      </Card>

      {error === null ? null : <Alert type="error" showIcon message="加载失败" description={error} />}

      <Card size="small" title={`已摄入文档（${visible.length}）`} className="section-card">
        {visible.length === 0 ? (
          <Empty description="没有文档" />
        ) : (
          <Table<DocumentInfo>
            size="small"
            rowKey={(row) => `${row.collection}:${row.doc_id}`}
            dataSource={visible}
            loading={loading}
            pagination={{ pageSize: 20 }}
            columns={[
              { title: '文件', dataIndex: 'file_path', ellipsis: true },
              {
                title: '集合',
                dataIndex: 'collection',
                width: 140,
                render: (value: string) => <Tag>{value}</Tag>,
              },
              { title: 'chunk', dataIndex: 'chunk_count', width: 90 },
              {
                title: '状态',
                dataIndex: 'status',
                width: 100,
                render: (value: string) => (
                  <Tag color={value === 'success' ? 'green' : 'red'}>{value}</Tag>
                ),
              },
              { title: 'doc_id', dataIndex: 'doc_id', width: 170, ellipsis: true },
              { title: '最近处理', dataIndex: 'updated_at', width: 220 },
              {
                title: '操作',
                width: 90,
                render: (_: unknown, row) => (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => {
                      api
                        .documentDetail(row.doc_id, row.collection)
                        .then(setDetail)
                        .catch((caught: Error) => setError(caught.message));
                    }}
                  >
                    详情
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Card>

      <DocumentDetailDrawer detail={detail} onClose={() => setDetail(null)} />
    </>
  );
}

/** 详情抽屉（拆出来让表格那段 JSX 不至于太长） */
function DocumentDetailDrawer({
  detail,
  onClose,
}: {
  readonly detail: DocumentDetail | null;
  readonly onClose: () => void;
}): ReactElement {
  return (
    <Drawer
      width={760}
      open={detail !== null}
      onClose={onClose}
      title={detail?.info.file_path ?? ''}
    >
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
            detail.chunks.map((chunk, index) => (
              <Card
                key={chunk.chunk_id}
                size="small"
                className="section-card"
                title={`#${index + 1} · ${chunk.chunk_id}`}
              >
                <Typography.Paragraph ellipsis={{ rows: 6, expandable: true, symbol: '展开' }}>
                  {chunk.text}
                </Typography.Paragraph>
                <pre className="meta-json">{JSON.stringify(chunk.metadata, null, 2)}</pre>
              </Card>
            ))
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
    </Drawer>
  );
}
