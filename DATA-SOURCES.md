# 词汇数据来源与许可

本仓库的 `answerbank.json`、`lexicon.json` 和 `conceptnet-zh.json` 是从下列开放数据筛选、转换得到的。数据文件可随游戏一起分发。各上游许可只作用于相应数据及其派生数据；游戏代码和数据的许可应分别理解。

| 本仓库文件 | 上游项目 | 版本、用途与许可 |
| --- | --- | --- |
| `answerbank.json`、`lexicon.json` | [Chinese Open Wordnet](https://github.com/bond-lab/cow) | 1.1；中文词形、词性及词义映射；[WordNet 风格许可](https://github.com/bond-lab/cow/blob/main/LICENSE) |
| `lexicon.json` | [Open Multilingual Wordnet English](https://github.com/omwn/omw-data) | 2.0；跨语言词义节点和关系；[WordNet 许可](https://wordnet.princeton.edu/license-and-commercial-use) |
| `answerbank.json` | [jieba 词典](https://github.com/fxsjy/jieba/blob/master/jieba/dict.txt) | 名词标记与词频筛选；[MIT 许可](https://github.com/fxsjy/jieba/blob/master/LICENSE) |
| `conceptnet-zh.json` | [ConceptNet](https://github.com/commonsense/conceptnet5/wiki/Downloads) | 5.7；中文常识关系的简体化、筛选结果；[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |

ConceptNet 的完整贡献者及来源说明见其 [DATA-CREDITS](https://github.com/commonsense/conceptnet5/blob/master/DATA-CREDITS.txt)。`conceptnet-zh.json` 是经过筛选、合并和简体转换的派生数据，按 **CC BY-SA 4.0** 分享；使用或再分发该文件时应保留来源、许可与变更说明。简繁转换使用 [OpenCC-JS](https://github.com/nk2028/opencc-js)。

构建步骤：将 COW 1.1 与 OMW English 2.0 导入 `wn` 的数据库 `.wn_data/wn.db`，将 jieba `dict.txt` 保存为 `.source-data/jieba-dict.txt`，执行 `build-lexicon.py`、`build-answerbank.py`。答案池仅收录 2–3 字且 jieba 标记为 `n` 的词；COW 也标记为名词者需词频至少 150，其余需词频至少 800。这一高频补充规则使“家人、面条、公司”等缺少 COW 名词标记的常见词也能进入信封。将 ConceptNet 5.7 assertions gzip 保存为 `.source-data/conceptnet-assertions.csv.gz`，执行 `build-conceptnet.py` 和 `node simplify-conceptnet.mjs`。原始下载文件已被 `.gitignore` 排除。
