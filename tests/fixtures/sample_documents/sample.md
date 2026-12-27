# 样例文档（用于后续 ingestion / retrieval 测试）

RAG（Retrieval-Augmented Generation）先用检索找到相关片段，再交给 LLM 生成答案。

混合检索（Hybrid Search）由两路组成：
- Dense：向量语义相似度，解决同义词与模糊表达
- Sparse（BM25）：关键词精确匹配，解决专有名词

两路结果通过 RRF（Reciprocal Rank Fusion）融合，再经过 Rerank 精排。
