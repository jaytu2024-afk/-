# 藏词大作战（中文联机版）

本机部署的 2–8 人联机猜词游戏。服务器从 **4,386 个较常见的 2–3 字中文名词**中随机抽取隐藏词；玩家可输入任意 1–8 个汉字的提示词和猜测词。**所有相似度由你配置的大模型依据 [判分 SKILL](skills/word-relation-scoring/SKILL.md)给出**。服务器不使用语义向量、词网、拼音规则或其他判分回退。

## 启动

安装 Node.js 20 或更新版本，并在**项目目录**打开 PowerShell。先复制配置模板，填写实际可用的接口和模型，再启动网站：

```powershell
Copy-Item llm.config.example.json llm.config.local.json
notepad llm.config.local.json
npm start
```

模板中的 OpenAI 地址只是**示例**，复制后不会自动获得 API 使用权。`apiUrl` 要填**完整的 Chat Completions 请求地址**，`model` 要填该服务实际提供的模型 ID，`apiKey` 填该服务的密钥（本机免密服务留空），`timeoutMs` 是请求超时毫秒数。项目采用 [OpenAI 兼容的 Chat Completions 协议](https://developers.openai.com/api/reference/resources/chat)；提供该协议、且能按提示返回 JSON 的模型服务可接入。只有私有协议的服务需要先启用兼容接口或使用网关，不能只改模型名称。

`llm.config.local.json` 是服务器本地文件，已被 Git 忽略，**不要把真实密钥写进 `llm.config.example.json`、前端代码或任何已追踪文件，也不要用 `git add -f` 强制添加本地配置**。也可不创建本地配置文件，改用服务器环境变量 `LLM_API_URL`、`LLM_MODEL`、`LLM_API_KEY`、`LLM_TIMEOUT_MS`；环境变量优先于本地文件。修改配置或 SKILL 后，后续词对会用新配置，已展示在房间里的历史分数不追溯更改。

### 接口示例

| 服务 | `apiUrl` | `model` | `apiKey` |
| --- | --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/reference/resources/chat) | `https://api.openai.com/v1/chat/completions` | 账户可用的模型 ID | OpenAI API Key |
| [Ollama 本机服务](https://docs.ollama.com/api/openai-compatibility) | `http://127.0.0.1:11434/v1/chat/completions` | 本机已下载的模型名，如 `qwen2.5:7b` | 留空 |
| [LM Studio 本机服务](https://lmstudio.ai/docs/developer/openai-compat) | `http://127.0.0.1:1234/v1/chat/completions` | 服务中已加载的模型 ID | 留空，除非你启用了认证 |

使用 Ollama 或 LM Studio 前，先自行启动其服务并加载模型。远端接口若填写 API Key，必须使用 HTTPS；本机回环地址允许 HTTP。模型的中文能力、输出格式遵循程度、速度和费用各不相同，换模型后请在单人试词页先测几组词。

**ChatGPT Plus 与普通 API 调用分开计费。**使用 OpenAI 地址时，需有可用的 OpenAI API 账户、密钥和额度；Plus 订阅本身不包含本项目的 API 调用费用，见 [OpenAI 的计费说明](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)。[ChatGPT 登录共享能力](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)也不提供访问当前对话内容的权限，因此本项目不能把当前对话当成模型接口。使用真正运行在本机的兼容模型服务，可以不填写云端 API Key。

本机访问 `http://localhost:3000`，单人试词访问 `http://localhost:3000/lab`。启动后先用“作文／写作”等词对测试：页面应返回分数和简明依据。房主点击“开始游戏”时会实际请求模型检查连接；未配置、接口失联或返回无效内容时，游戏留在大厅并显示错误，修好配置后可直接重试。若试词页报 503，请检查接口地址、模型名、模型服务是否运行及返回内容是否为 JSON。试词页每次随机展示 60 个候选答案，也可自行输入词条。保持服务器终端运行。

同一局域网的玩家访问 `http://主机的局域网IPv4地址:3000`。跨互联网直连仍需公网 IPv4、路由器 TCP 3000 端口转发和防火墙放行。可用 `PORT` 环境变量更换端口。游戏网页由本机提供；**隐藏词和提示词会发送到你配置的模型接口**。远端服务可能收费；若模型确实运行在本机，则没有云端按次 API 费用。

## 玩法

1. 房主建房，其他玩家凭六位房间号加入。房主开局后，系统自动给每人分发一个信封，内有五个不重复的隐藏词。信封从高、中、低三个词频段抽取，全场不重复；每人可在记分牌旁查看自己的词。
2. 全场两轮，每轮每人当一次出题人。出题人从自己的信封选择未使用的隐藏词，其他人看不到。
3. 每阶段出题人有 15 分钟，最多提交十个自由中文提示词。配置的模型按 SKILL 判分；达到 95% 即进入猜测。若时间或次数用完而未达到 95%，同一模型生成并判定一个补充提示词。
4. 其他人在五分钟内同时提交答案。每人可交一个答案，也可花一枚皮斯交两个不同答案。全部提交或计时结束后揭晓。
5. 猜中者第一轮各得 1 分。全员未猜中时出题人按阶段分别得 1、2、3 分，最多三阶段；第二轮得分翻倍。

房间进度保存在 `data/rooms.json`。重启后可使用原浏览器身份继续。掉线玩家的出题回合可由房主跳过。

房间右上角的“退出房间”在所有阶段可用。离场会释放席位；房主离场时自动转交房主，出题人离场时跳过当前出题回合。如果只剩一人，对局提前结束。即使服务器暂时无法确认离场，页面也会返回首页并给出提示。

## 判分与故障处理

每次判分把服务器端的 SKILL 全文和词对交给配置的模型接口。模型返回 JSON 格式的百分比及简明依据；单人试词页显示两者。同一词对在同一模型配置及 SKILL 版本下缓存一次判分，降低重复请求费用并保持本局分数一致。系统补词及其分数也由模型一次给出。

若接口地址或模型名缺失，页面仍可打开，但无法开局；接口连接失败、限流或输出无效时也返回错误，不会改用其他算法给出分数。出题人提交提示时页面显示等待状态，失败后保留输入供重试。第十个提示触发的自动补词若失败，整个提交保持未完成，可重新提交该提示。计时触发的自动补词失败后每 30 秒重试，直到模型恢复。默认请求超时为 120 秒。

SKILL 的人工校准锚点包括“作文／写作 98%”“苹果／平安 97%”“苹果／水果 94%”等。它们是提示模型保持判断一致的示例，**不是代码中硬编码的词对分数**。节目原版算法未公开，本项目不保证得到节目系统的相同百分比。

答案池 `answerbank.json` 来自中文开放词网与 jieba 词频筛选，只负责抽词，不参与判分。来源及许可见 [DATA-SOURCES.md](DATA-SOURCES.md)。

## 验证

```powershell
npm test
```

测试用模拟兼容接口检查 SKILL 是否进入请求、游戏流程是否调用模型、缓存与故障时无回退。测试不代表你实际配置的模型对全部词对的评分质量。
