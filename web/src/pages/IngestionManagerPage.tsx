/**
 * 页面 3 · Ingestion 管理（DEV_SPEC 3.4.5 / G4）
 *
 * 三件事：**浏览器上传 PDF**（切片 10）、**按服务器路径触发摄取并看进度**（`on_progress`）、
 * **删除已摄入文档**（跨 4 存储协调删除）。
 *
 * 两处踩过的坑（切片 11 修）：
 *  1. **目标集合不能写死 `docs`**：那会在用户不知情时**新建一个集合**（真机日志里就出现过）。
 *     现在默认取「第一个已有集合」，没有就留空让用户填，两个入口共用同一个集合选择器；
 *  2. **进度条不能只活在组件里**：切路由会把组件卸载 → 状态与轮询一起没了。
 *     现在轮询归 `jobStore`（模块单例），头部还有常驻指示器（`JobIndicator`）。
 */
import {
  Alert,
  App,
  AutoComplete,
  Button,
  Card,
  Form,
  Input,
  Popconfirm,
  Progress,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
} from 'antd';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { UploadOutlined } from '@ant-design/icons';

import { api } from '../api';
import { progressPercent, useJob } from '../lib/useJob';
import type { CollectionStats, DeleteResult, DocumentInfo } from '../types';

export function IngestionManagerPage(): ReactElement {
  const { message } = App.useApp();
  const { job, error: jobError, start } = useJob('ingest');
  const [collections, setCollections] = useState<CollectionStats[]>([]);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [path, setPath] = useState('docs/lessons');
  const [collection, setCollection] = useState('');
  const [force, setForce] = useState(false);
  const [lastDelete, setLastDelete] = useState<DeleteResult | null>(null);
  // 课 8 切片 10 · 浏览器上传：选中的文件 + 上传中状态
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  /** 只在第一次加载时帮用户挑一次默认集合（之后用户清空就尊重他的清空） */
  const defaultedRef = useRef(false);

  const reload = useCallback(async () => {
    const [stats, docs] = await Promise.all([api.collections(), api.documents()]);
    setCollections(stats);
    setDocuments(docs);
  }, []);

  useEffect(() => {
    void reload().catch(() => undefined);
  }, [reload]);

  // 默认集合 = 第一个已有集合（**不写死 `docs`**，免得悄悄建一个新集合）；一个都没有就留空让人填
  useEffect(() => {
    const first = collections[0];
    if (!defaultedRef.current && collection === '' && first !== undefined) {
      defaultedRef.current = true;
      setCollection(first.collection);
    }
  }, [collections, collection]);

  // 摄取成功 → 自动刷新列表（不然摄完页面还是旧的）。**完成提示在 JobIndicator**（切走也能收到）
  useEffect(() => {
    if (job?.status === 'succeeded') {
      void reload().catch(() => undefined);
    }
  }, [job?.status, job?.id, reload]);

  const collectionReady = collection.trim() !== '';

  /**
   * 课 8 切片 10 · 浏览器上传 → 立刻摄取。
   * 两步是分开的接口（`POST /api/uploads` 只落盘、`POST /api/ingest` 才花钱），
   * 但页面上合成一个按钮：传完拿到 `path` 就直接喂给摄取。
   */
  const handleUploadAndIngest = async (): Promise<void> => {
    if (pendingFile === null) {
      return;
    }
    setUploading(true);
    try {
      const uploaded = await api.uploadFile(pendingFile);
      setPath(uploaded.path);
      setPendingFile(null);
      await start(() => api.startIngest({ path: uploaded.path, collection, force }));
    } catch (caught) {
      void message.error((caught as Error).message);
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <Card size="small" title="浏览器上传（PDF / Markdown / 纯文本）" className="section-card">
        <Space wrap>
          <Upload
            accept=".pdf,.md,.markdown,.txt"
            maxCount={1}
            fileList={
              pendingFile === null
                ? []
                : [{ uid: 'pending', name: pendingFile.name, status: 'done' as const }]
            }
            beforeUpload={(file) => {
              setPendingFile(file);
              return false; // 不让 antd 自己发请求 —— 我们走自己的 /api/uploads
            }}
            onRemove={() => {
              setPendingFile(null);
            }}
          >
            <Button icon={<UploadOutlined />}>选择文件</Button>
          </Upload>
          <Space size={6}>
            <Typography.Text>目标集合</Typography.Text>
            <CollectionPicker
              value={collection}
              onChange={setCollection}
              collections={collections}
            />
          </Space>
          <Button
            type="primary"
            disabled={pendingFile === null || !collectionReady}
            loading={uploading}
            onClick={() => void handleUploadAndIngest()}
          >
            {collectionReady ? `上传并摄取到「${collection}」` : '先选目标集合'}
          </Button>
          <Typography.Text type="secondary">
            最大 50MB；先落盘到 <code>uploads_dir</code>，再走同一条摄取链路（幂等/进度/任务都一样）
          </Typography.Text>
        </Space>
      </Card>

      <Card size="small" title="触发摄取（服务器本地路径）" className="section-card">
        <Form
          layout="inline"
          onFinish={() => {
            void start(() => api.startIngest({ path, collection, force }));
          }}
        >
          <Form.Item label="文件 / 目录路径">
            <Input value={path} onChange={(event) => setPath(event.target.value)} style={{ width: 300 }} />
          </Form.Item>
          <Form.Item label="目标集合">
            <CollectionPicker
              value={collection}
              onChange={setCollection}
              collections={collections}
            />
          </Form.Item>
          <Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              disabled={!collectionReady}
              loading={job?.status === 'running'}
            >
              开始摄取{force ? '（强制）' : ''}
            </Button>
          </Form.Item>
          <Form.Item>
            <Button onClick={() => setForce((previous) => !previous)}>{force ? '强制重跑：开' : '强制重跑：关'}</Button>
          </Form.Item>
        </Form>

        {job === null ? null : <JobProgress job={job} />}
        {jobError === null ? null : <Alert type="error" showIcon message="任务失败" description={jobError} />}
      </Card>

      {lastDelete === null ? null : (
        <Alert
          className="section-card"
          type={lastDelete.complete ? 'success' : 'warning'}
          showIcon
          message={
            lastDelete.complete
              ? `已删除：向量 ${lastDelete.vector_deleted} / BM25 ${lastDelete.bm25_removed} / 图片 ${lastDelete.images_deleted} / 历史 ${lastDelete.history_removed}`
              : '部分删除成功（其余失败，再点一次删除即可重试）'
          }
          description={lastDelete.errors.join('；')}
        />
      )}

      <Card size="small" title="已摄入文档（可删除）" className="section-card">
        <Table<DocumentInfo>
          size="small"
          rowKey={(row) => `${row.collection}:${row.doc_id}`}
          dataSource={documents}
          pagination={{ pageSize: 10 }}
          columns={[
            { title: '文件', dataIndex: 'file_path', ellipsis: true },
            { title: '集合', dataIndex: 'collection', width: 130 },
            { title: 'chunk', dataIndex: 'chunk_count', width: 80 },
            {
              title: '操作',
              width: 100,
              render: (_: unknown, row) => (
                <Popconfirm
                  title="确认删除该文档？"
                  description="会同时删向量库 / BM25 / 图片索引 / 摄取历史，不可撤销"
                  onConfirm={() => {
                    api
                      .deleteDocument(row.doc_id, row.collection)
                      .then(async (result) => {
                        setLastDelete(result);
                        await reload();
                      })
                      .catch((caught: Error) => void message.error(caught.message));
                  }}
                >
                  <Button danger type="link" size="small">
                    删除
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}

/**
 * 目标集合选择器：**选已有的，或直接输入一个新名字**。
 * 两个入口（浏览器上传 / 服务器路径）共用同一个 `collection` state —— 上面改了下面跟着变。
 */
function CollectionPicker({
  value,
  onChange,
  collections,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly collections: readonly CollectionStats[];
}): ReactElement {
  return (
    <AutoComplete
      style={{ width: 190 }}
      value={value}
      onChange={onChange}
      options={collections.map((item) => ({ value: item.collection }))}
      placeholder="选已有集合，或输入新名字"
      allowClear
    />
  );
}

/** 进度条 + 最后一个事件（`on_progress` 的当前阶段/步数） */
function JobProgress({ job }: { readonly job: NonNullable<ReturnType<typeof useJob>['job']> }): ReactElement {
  const last = job.progress.at(-1);
  return (
    <div className="section-card">
      <Progress
        percent={progressPercent(job)}
        status={job.status === 'failed' ? 'exception' : job.status === 'succeeded' ? 'success' : 'active'}
      />
      <Space wrap size="small">
        <Tag color={job.status === 'failed' ? 'red' : job.status === 'succeeded' ? 'green' : 'blue'}>
          {job.status}
        </Tag>
        {last === undefined ? null : (
          <span>
            {last.stage} {last.current}/{last.total}
          </span>
        )}
        {job.error === undefined ? null : <span>{job.error}</span>}
      </Space>
    </div>
  );
}
