/**
 * 课 8 · 应用外壳（Ant Design 中后台布局 + 六页面导航）
 *
 * 为什么不用 react-router：6 个页面、没有嵌套路由、没有 URL 参数要解析 ——
 * 一个 `location.hash` 就够（刷新不丢当前页、可以分享链接），省一个依赖。
 * 侧边栏是本仓库对 spec「六页面」的实现：一页一个 menu item，key 就是 hash。
 */
import {
  ApiOutlined,
  AppstoreOutlined,
  CloudUploadOutlined,
  DatabaseOutlined,
  FileSearchOutlined,
  RiseOutlined,
} from '@ant-design/icons';
import { App as AntdApp, ConfigProvider, Layout, Menu, Typography } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import type { ReactElement } from 'react';
import { useEffect, useState } from 'react';

import { DataBrowserPage } from './pages/DataBrowserPage';
import { EvaluationPage } from './pages/EvaluationPage';
import { IngestionManagerPage } from './pages/IngestionManagerPage';
import { IngestionTracesPage } from './pages/IngestionTracesPage';
import { OverviewPage } from './pages/OverviewPage';
import { QueryTracesPage } from './pages/QueryTracesPage';
import { JobIndicator } from './components/JobIndicator';

type PageKey = 'overview' | 'browser' | 'ingest' | 'ingest-traces' | 'query-traces' | 'eval';

const PAGES: ReadonlyArray<{
  readonly key: PageKey;
  readonly label: string;
  readonly icon: ReactElement;
  readonly render: () => ReactElement;
}> = [
  { key: 'overview', label: '系统总览', icon: <AppstoreOutlined />, render: () => <OverviewPage /> },
  { key: 'browser', label: '数据浏览器', icon: <DatabaseOutlined />, render: () => <DataBrowserPage /> },
  { key: 'ingest', label: 'Ingestion 管理', icon: <CloudUploadOutlined />, render: () => <IngestionManagerPage /> },
  { key: 'ingest-traces', label: 'Ingestion 追踪', icon: <ApiOutlined />, render: () => <IngestionTracesPage /> },
  { key: 'query-traces', label: 'Query 追踪', icon: <FileSearchOutlined />, render: () => <QueryTracesPage /> },
  { key: 'eval', label: '评估面板', icon: <RiseOutlined />, render: () => <EvaluationPage /> },
];

function pageFromHash(): PageKey {
  const key = window.location.hash.replace(/^#\/?/, '');
  return PAGES.some((page) => page.key === key) ? (key as PageKey) : 'overview';
}

export function App(): ReactElement {
  const [page, setPage] = useState<PageKey>(pageFromHash);

  useEffect(() => {
    const onHashChange = (): void => setPage(pageFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const current = PAGES.find((item) => item.key === page) ?? PAGES[0]!;

  const navigate = (key: PageKey): void => {
    window.location.hash = `#/${key}`;
    setPage(key);
  };

  return (
    <ConfigProvider locale={zhCN}>
      <AntdApp>
        <Layout className="app-layout">
          <Layout.Sider theme="light" width={216} className="app-sider">
            <div className="app-brand">
              <Typography.Text strong>Modular RAG</Typography.Text>
              <Typography.Text type="secondary">控制台</Typography.Text>
            </div>
            <Menu
              mode="inline"
              selectedKeys={[current.key]}
              items={PAGES.map((item) => ({ key: item.key, icon: item.icon, label: item.label }))}
              onClick={({ key }) => {
                navigate(key as PageKey);
              }}
            />
          </Layout.Sider>
          <Layout>
            <Layout.Header className="app-header">
              <Typography.Title level={4} className="app-title">
                {current.label}
              </Typography.Title>
              {/* 切片 11：后台任务指示器 —— 切到别的页面也能看到谁在跑、跑到哪 */}
              <JobIndicator onOpen={(kind) => navigate(kind === 'evaluation' ? 'eval' : 'ingest')} />
            </Layout.Header>
            <Layout.Content className="app-content">{current.render()}</Layout.Content>
          </Layout>
        </Layout>
      </AntdApp>
    </ConfigProvider>
  );
}
