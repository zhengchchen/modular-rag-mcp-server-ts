/**
 * 课 8 · 前端入口（Vite 注入点）
 * 样式只有一份 `styles.css`：Ant Design 负责组件外观，我们只补瀑布图那几个类。
 */
import 'antd/dist/reset.css';
import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('index.html 里缺少 #root');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
