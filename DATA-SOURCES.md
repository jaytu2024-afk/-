# 答案词库来源

`answerbank.json` 仅用于随机抽取信封答案，**不参与相似度判定**。构建时用 [Chinese Open Wordnet 1.1](https://github.com/bond-lab/cow) 的名词标记和 [jieba 词典](https://github.com/fxsjy/jieba/blob/master/jieba/dict.txt) 的词性、词频筛选 2–3 字常见词：开放词网确认的名词要求 jieba 词频至少 150，其余 jieba 名词要求至少 800。生成结果包含 4,386 个词。

Chinese Open Wordnet 的[许可](https://github.com/bond-lab/cow/blob/main/LICENSE)和 jieba 的 [MIT 许可](https://github.com/fxsjy/jieba/blob/master/LICENSE)分别适用于其来源数据。`build-answerbank.py` 可用本地的 `.wn_data/wn.db` 与 `.source-data/jieba-dict.txt` 重新生成答案池；这些原始文件没有提交到仓库。

判分使用服务器端的 [SKILL.md](skills/word-relation-scoring/SKILL.md) 与 OpenAI API，不读取词网、ConceptNet 或预下载的向量模型。
