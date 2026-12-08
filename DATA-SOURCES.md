# 答案词库来源

`answerbank.json` 仅用于随机抽取信封答案，**不参与相似度判定**。词库收录 3,939 个 2–3 字中文名词。构建脚本先从 [Chinese Open Wordnet 1.1](https://github.com/bond-lab/cow) 与 [jieba 词典](https://github.com/fxsjy/jieba/blob/master/jieba/dict.txt) 获取候选名词，再用 [wordfreq 3.1.1](https://github.com/rspeer/wordfreq) 的中文词频筛除低频词；少数常见但在词频数据中偏低的名词由人工保留。`answerbank-curation.json` 记录保留词和排除的非名词、专名、生僻专业词。词典的词性标记并非完美，发现漏网词可继续加入排除清单。

构建时，开放词网确认的名词要求 jieba 词频至少 150，其余 jieba 名词要求至少 800，并且要求 wordfreq Zipf 词频至少 3.1 或进入人工保留清单。生成的词按通用词频排序，分层抽取信封词。

来源及许可：[Chinese Open Wordnet 许可](https://github.com/bond-lab/cow/blob/main/LICENSE)、[jieba MIT 许可](https://github.com/fxsjy/jieba/blob/master/LICENSE)、[wordfreq 许可与数据声明](https://github.com/rspeer/wordfreq/blob/master/NOTICE.md)。wordfreq 由 Robyn Speer 提供，其词频数据采用 CC BY-SA 4.0。本项目对来源数据做了筛选、排序和人工修订，生成的答案列表按 CC BY-SA 4.0 分享。

`build-answerbank.py` 可用本地的 `.wn_data/wn.db` 与 `.source-data/jieba-dict.txt` 重新生成答案池；这些原始文件没有提交到仓库。重建还需安装 `wordfreq==3.1.1`。Node 游戏运行时无需安装 Python 或 wordfreq。

判分使用服务器端的 [SKILL.md](skills/word-relation-scoring/SKILL.md) 与用户配置的大模型接口，不读取词网、wordfreq 或预下载的向量模型。
